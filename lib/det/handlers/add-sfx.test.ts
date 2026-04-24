// DET-8b unit test. Runs real ffmpeg with a synthesised SFX + parent clip.

import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { describe, it, expect } from "vitest";

import ffmpegStaticPath from "ffmpeg-static";

import { BUCKETS } from "@/lib/clients/supabase";
import type { RunFfmpegDeps } from "@/lib/det/ffmpeg";
import type { HandlerContext } from "@/lib/tools/dispatch";
import type { VideoRow } from "@/lib/repo/videos";
import { sfxStorageKey } from "@/lib/det/audio/library";
import { sfxLavfiFilter } from "@/lib/det/audio/synth";
import { buildSfxFilter, makeAddSfxHandler } from "./add-sfx";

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
        `testsrc=duration=${seconds}:size=640x360:rate=15`,
        "-f",
        "lavfi",
        "-i",
        `sine=frequency=440:duration=${seconds}`,
        "-shortest",
        "-pix_fmt",
        "yuv420p",
        path,
      ],
      { stdio: ["ignore", "ignore", "pipe"] as const },
    );
    proc.on("error", reject);
    proc.on("close", (code: number | null) =>
      code === 0 ? resolve() : reject(new Error(`gen exited ${code}`)),
    );
  });
  return path;
}

async function genSfxMp3(dir: string, sfx: "whoosh" | "impact"): Promise<string> {
  const bin = ffmpegStaticPath;
  if (!bin) throw new Error("ffmpeg-static missing");
  const path = join(dir, `${sfx}.mp3`);
  await new Promise<void>((resolve, reject) => {
    const proc = spawn(
      bin,
      [
        "-y",
        "-filter_complex",
        sfxLavfiFilter(sfx),
        "-map",
        "[out]",
        "-b:a",
        "128k",
        "-ar",
        "44100",
        path,
      ],
      { stdio: ["ignore", "ignore", "pipe"] as const },
    );
    proc.on("error", reject);
    proc.on("close", (code: number | null) =>
      code === 0 ? resolve() : reject(new Error(`sfx exited ${code}`)),
    );
  });
  return path;
}

function fakeVideo(overrides: Partial<VideoRow> = {}): VideoRow {
  const base: VideoRow = {
    id: randomUUID(),
    project_id: "proj-1",
    parent_id: null,
    source_type: "upload",
    prompt: null,
    video_url: null,
    thumb_url: null,
    storage_key: "videos/proj-1/src.mp4",
    duration_s: 3,
    aspect_ratio: "16:9",
    shot_metadata_json: {},
    subject_lora_url: null,
    created_at: new Date().toISOString(),
  };
  return { ...base, ...overrides };
}

function memoryDeps(
  uploads: Map<string, Buffer>,
  parentSrc: string,
  sfxSrc: string,
): RunFfmpegDeps {
  return {
    download: async (url, dst) => {
      if (url.startsWith("mem://videos/")) {
        await writeFile(dst, await readFile(parentSrc));
        return;
      }
      if (url.startsWith("mem://audio/")) {
        await writeFile(dst, await readFile(sfxSrc));
        return;
      }
      throw new Error(`unsupported url ${url}`);
    },
    upload: async (bucket, key, src) => {
      uploads.set(`${bucket}/${key}`, await readFile(src));
    },
    sign: async (bucket, key) => `mem://${bucket}/${key}`,
  };
}

function fakeCtx(project_id = "proj-1"): HandlerContext {
  return {
    project_id,
    request_id: "req-1",
    job_id: "job-1",
    emitStage: async () => undefined,
  };
}

describe("add_sfx handler", () => {
  it("overlays a one-shot SFX and emits a derived child row", async () => {
    const dir = await mkdtemp(join(tmpdir(), "det-sfx-test-"));
    try {
      const parentSrc = await genClip(dir, 3);
      const sfxSrc = await genSfxMp3(dir, "whoosh");
      const parent = fakeVideo({ id: "parent-1", duration_s: 3 });

      const uploads = new Map<string, Buffer>();
      const children: VideoRow[] = [];
      const handler = makeAddSfxHandler({
        ffmpeg: memoryDeps(uploads, parentSrc, sfxSrc),
        getVideo: async () => parent,
        createVideo: async (input) => {
          const row = fakeVideo({
            id: "child-sfx",
            project_id: input.project_id,
            parent_id: input.parent_id ?? null,
            source_type: input.source_type,
            storage_key: input.storage_key ?? null,
            video_url: input.video_url ?? null,
            duration_s: input.duration_s ?? null,
          });
          children.push(row);
          return row;
        },
        signPlaybackUrl: async (key) => `mem://${key}`,
      });

      const result = (await handler(
        { video_id: "parent-1", sfx: "whoosh", at_s: 1.2, volume_db: -6 },
        fakeCtx(),
      )) as {
        video_id: string;
        parent_id: string;
        sfx: string;
        at_s: number;
        storage_key: string;
      };

      expect(result.video_id).toBe("child-sfx");
      expect(result.parent_id).toBe("parent-1");
      expect(result.sfx).toBe("whoosh");
      expect(result.at_s).toBe(1.2);
      expect(result.storage_key.startsWith(`${BUCKETS.videos}/proj-1/`)).toBe(true);
      expect(children[0].source_type).toBe("derived");

      const uploaded = [...uploads.entries()].find(([k]) =>
        k.startsWith(`${BUCKETS.videos}/proj-1/`),
      );
      if (!uploaded) throw new Error("no upload captured");
      expect(uploaded[1].length).toBeGreaterThan(0);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 90_000);

  it("signs the SFX track from its canonical library storage_key", async () => {
    const signed: string[] = [];
    const handler = makeAddSfxHandler({
      getVideo: async () => fakeVideo(),
      createVideo: async () => fakeVideo({ id: "c" }),
      signPlaybackUrl: async (key) => {
        signed.push(key);
        return `mem://${key}`;
      },
      ffmpeg: { download: async () => undefined, upload: async () => undefined, sign: async () => "mem://x" },
    });
    await handler(
      { video_id: "p", sfx: "impact", at_s: 0.5, volume_db: -6 },
      fakeCtx(),
    ).catch(() => undefined);
    expect(signed).toContain(sfxStorageKey("impact"));
  });

  it("rejects a cross-project video_id", async () => {
    const handler = makeAddSfxHandler({
      getVideo: async () => fakeVideo({ project_id: "proj-OTHER" }),
      createVideo: async () => fakeVideo(),
      signPlaybackUrl: async () => "",
    });
    await expect(
      handler(
        { video_id: "x", sfx: "whoosh", at_s: 0, volume_db: -6 },
        fakeCtx("proj-1"),
      ),
    ).rejects.toThrow(/belongs to project proj-OTHER/);
  });
});

describe("buildSfxFilter", () => {
  it("delays the SFX by at_s*1000 ms on both channels", () => {
    const g = buildSfxFilter({ atS: 1.25, sfxGain: 0.5 });
    expect(g).toContain("adelay=1250|1250");
    expect(g).toContain("volume=0.5");
    expect(g).toContain("amix=inputs=2:duration=first");
  });
  it("clamps negative at_s to zero", () => {
    const g = buildSfxFilter({ atS: -5, sfxGain: 1 });
    expect(g).toContain("adelay=0|0");
  });
});
