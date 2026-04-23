// DET-2 unit test.
// Runs the real ffmpeg-static binary so the arg vector + -c copy path are
// genuinely exercised. DB + storage are stubbed in-memory.

import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { describe, it, expect } from "vitest";

import ffmpegStaticPath from "ffmpeg-static";

import { BUCKETS, type BucketName } from "@/lib/clients/supabase";
import type { RunFfmpegDeps } from "@/lib/det/ffmpeg";
import type { LongJobMessage } from "@/lib/tools/types";
import { trimHandler, type TrimDeps } from "./trim";
import type { VideoRow } from "./videos";

async function genClip(dir: string, seconds: number): Promise<string> {
  const bin = ffmpegStaticPath;
  if (!bin) throw new Error("ffmpeg-static missing");
  const path = join(dir, "src.mp4");
  await new Promise<void>((resolve, reject) => {
    const proc = spawn(
      bin,
      [
        "-y",
        "-f",
        "lavfi",
        "-i",
        `testsrc=duration=${seconds}:size=320x240:rate=10`,
        "-pix_fmt",
        "yuv420p",
        path,
      ],
      { stdio: ["ignore", "ignore", "pipe"] as const },
    );
    proc.on("error", reject);
    proc.on("close", (code: number | null) =>
      code === 0 ? resolve() : reject(new Error(`testsrc exited ${code}`)),
    );
  });
  return path;
}

function fakeVideoRow(overrides: Partial<VideoRow> = {}): VideoRow {
  const base: VideoRow = {
    id: randomUUID(),
    project_id: "proj-1",
    parent_id: null,
    source_type: "upload",
    prompt: null,
    video_url: null,
    thumb_url: null,
    storage_key: "videos/proj-1/src.mp4",
    duration_s: 10,
    aspect_ratio: "16:9",
    shot_metadata_json: {},
    subject_lora_url: null,
    created_at: new Date().toISOString(),
  };
  return { ...base, ...overrides };
}

function memoryFfmpegDeps(
  uploads: Map<string, Buffer>,
  localSource: string,
): RunFfmpegDeps {
  return {
    download: async (url, dst) => {
      if (url.startsWith("mem://src")) {
        await writeFile(dst, await readFile(localSource));
        return;
      }
      throw new Error(`memoryFfmpegDeps: unsupported url ${url}`);
    },
    upload: async (bucket, key, src) => {
      uploads.set(`${bucket}/${key}`, await readFile(src));
    },
    sign: async (bucket, key) => `mem://${bucket}/${key}`,
  };
}

describe("trimHandler", () => {
  it("trims the parent clip, inserts a child videos row, and emits canonical events", async () => {
    const dir = await mkdtemp(join(tmpdir(), "det-trim-test-"));
    try {
      const src = await genClip(dir, 6);

      const parent = fakeVideoRow({
        id: "parent-1",
        storage_key: "videos/proj-1/src.mp4",
        duration_s: 6,
        aspect_ratio: "4:3",
      });

      const uploads = new Map<string, Buffer>();
      const children: VideoRow[] = [];
      const events: LongJobMessage[] = [];

      const deps: TrimDeps = {
        ffmpeg: memoryFfmpegDeps(uploads, src),
        signPlaybackUrl: async (b: BucketName, p: string) => `mem://src/${b}/${p}`,
        loadVideo: async (id) => {
          expect(id).toBe("parent-1");
          return parent;
        },
        insertChildVideo: async (input) => {
          const row = fakeVideoRow({
            id: "child-1",
            project_id: input.project_id,
            parent_id: input.parent_id,
            source_type: "derived",
            storage_key: input.storage_key,
            video_url: input.video_url,
            duration_s: input.duration_s,
            aspect_ratio: input.aspect_ratio ?? null,
          });
          children.push(row);
          return row;
        },
      };

      const result = await trimHandler(
        { video_id: "parent-1", start_s: 1, end_s: 4 },
        {
          tool_name: "trim",
          job_id: "job-xyz",
          emit: (msg) => void events.push(msg),
        },
        deps,
      );

      expect(result.video_id).toBe("child-1");
      expect(result.parent_id).toBe("parent-1");
      expect(result.duration_s).toBe(3);
      expect(result.video_url).toMatch(/^mem:\/\/videos\/proj-1\//);

      expect(children).toHaveLength(1);
      const child = children[0];
      expect(child.parent_id).toBe("parent-1");
      expect(child.source_type).toBe("derived");
      expect(child.storage_key ?? "").toMatch(
        new RegExp(`^${BUCKETS.videos}/proj-1/`),
      );
      expect(child.aspect_ratio).toBe("4:3");

      // An mp4 blob was uploaded to the videos bucket.
      const uploaded = [...uploads.entries()].find(([k]) => k.startsWith(`${BUCKETS.videos}/proj-1/`));
      if (!uploaded) throw new Error("no upload captured");
      expect(uploaded[1].length).toBeGreaterThan(0);

      const sequence = events.map((e) => `${e.event}:${e.stage ?? ""}`);
      expect(sequence).toEqual([
        "started:",
        "stage:download",
        "stage:running",
        "stage:upload",
        "completed:",
      ]);
      for (const e of events) expect(e.tool_name).toBe("trim");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 30_000);

  it("rejects when end_s <= start_s", async () => {
    await expect(
      trimHandler(
        { video_id: "x", start_s: 5, end_s: 5 },
        { tool_name: "trim" },
        {
          loadVideo: async () => fakeVideoRow(),
          insertChildVideo: async () => fakeVideoRow(),
          signPlaybackUrl: async () => "",
        },
      ),
    ).rejects.toThrow(/must be greater than/);
  });

  it("rejects videos with no storage_key", async () => {
    await expect(
      trimHandler(
        { video_id: "x", start_s: 0, end_s: 2 },
        { tool_name: "trim" },
        {
          loadVideo: async () => fakeVideoRow({ storage_key: null }),
          insertChildVideo: async () => fakeVideoRow(),
          signPlaybackUrl: async () => "",
        },
      ),
    ).rejects.toThrow(/has no storage_key/);
  });
});
