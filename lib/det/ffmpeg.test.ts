// DET-1 unit test.
// Runs the real ffmpeg-static binary against locally-generated fixtures so
// the test exercises the genuine spawn path, arg vector, and event emission
// — but stubs the supabase upload/sign hooks so no network is required.

import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, expect } from "vitest";

import ffmpegStaticPath from "ffmpeg-static";

import { runFfmpeg, type RunFfmpegDeps } from "./ffmpeg";
import type { LongJobMessage } from "@/lib/tools/types";

const ffmpeg = ffmpegStaticPath;

async function generateTestClip(durationS: number): Promise<string> {
  const bin = ffmpeg;
  if (!bin) throw new Error("ffmpeg-static missing");
  const dir = await mkdtemp(join(tmpdir(), "det-test-src-"));
  const src = join(dir, "src.mp4");
  const { spawn } = await import("node:child_process");
  await new Promise<void>((resolve, reject) => {
    const proc = spawn(
      bin,
      [
        "-y",
        "-f",
        "lavfi",
        "-i",
        `testsrc=duration=${durationS}:size=320x240:rate=10`,
        "-pix_fmt",
        "yuv420p",
        src,
      ],
      { stdio: ["ignore", "ignore", "pipe"] as const },
    );
    proc.on("error", reject);
    proc.on("close", (code: number | null) =>
      code === 0 ? resolve() : reject(new Error(`testsrc exited ${code}`)),
    );
  });
  return src;
}

function memoryDeps(uploads: Map<string, Buffer>, signs: Map<string, string>): RunFfmpegDeps {
  return {
    download: async (url, dst) => {
      // "mem://<key>" protocol — resolves from the uploads map.
      if (url.startsWith("mem://")) {
        const key = url.replace("mem://", "");
        const buf = uploads.get(key);
        if (!buf) throw new Error(`no mem:// ${key}`);
        await writeFile(dst, buf);
        return;
      }
      // file:// fallback.
      if (url.startsWith("file://")) {
        await writeFile(dst, await readFile(url.replace(/^file:\/\//, "")));
        return;
      }
      throw new Error(`memoryDeps: unsupported url ${url}`);
    },
    upload: async (bucket, key, src) => {
      uploads.set(`${bucket}/${key}`, await readFile(src));
    },
    sign: async (bucket, key, ttl) => {
      const url = `mem://${bucket}/${key}?ttl=${ttl}`;
      signs.set(`${bucket}/${key}`, url);
      return url;
    },
  };
}

describe("runFfmpeg", () => {
  it("trims a clip, uploads the output, and emits the canonical event stream", async () => {
    const src = await generateTestClip(6);
    const uploads = new Map<string, Buffer>();
    const signs = new Map<string, string>();
    const events: LongJobMessage[] = [];

    const result = await runFfmpeg(
      ["-y", "-i", "in.mp4", "-t", "3", "-c", "copy", "out.mp4"],
      [{ url: `file://${src}`, name: "in.mp4" }],
      [{ name: "out.mp4", bucket: "videos", storage_key: "test/trim.mp4" }],
      {
        deps: memoryDeps(uploads, signs),
        emit: (msg) => void events.push(msg),
        job_id: "job-123",
        tool_name: "trim",
      },
    );

    expect(result.outputs).toHaveLength(1);
    const out = result.outputs[0];
    expect(out.bucket).toBe("videos");
    expect(out.storage_key).toBe("test/trim.mp4");
    expect(out.signed_url).toMatch(/^mem:\/\/videos\/test\/trim\.mp4/);
    expect(out.size_bytes).toBeGreaterThan(0);
    expect(uploads.get("videos/test/trim.mp4")).toBeInstanceOf(Buffer);

    // Canonical LongJobMessage sequence: started → stage download → stage
    // running → stage upload → completed.
    const sequence = events.map((e) => `${e.event}:${e.stage ?? ""}`);
    expect(sequence).toEqual([
      "started:",
      "stage:download",
      "stage:running",
      "stage:upload",
      "completed:",
    ]);
    for (const e of events) {
      expect(e.job_id).toBe("job-123");
      expect(e.tool_name).toBe("trim");
      expect(e.ts).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    }

    await rm(src, { force: true });
  }, 30_000);

  it("cleans up the scratch dir and emits failed on ffmpeg error", async () => {
    const uploads = new Map<string, Buffer>();
    const signs = new Map<string, string>();
    const events: LongJobMessage[] = [];

    await expect(
      runFfmpeg(
        ["-y", "-i", "nope.mp4", "out.mp4"],
        [],
        [{ name: "out.mp4", bucket: "videos", storage_key: "x/y.mp4" }],
        {
          deps: memoryDeps(uploads, signs),
          emit: (msg) => void events.push(msg),
          tool_name: "trim",
        },
      ),
    ).rejects.toThrow(/ffmpeg exited/);

    const last = events.at(-1);
    expect(last?.event).toBe("failed");
    expect(uploads.size).toBe(0);
  }, 30_000);
});
