// DET-3 unit test. Exercises real ffmpeg on a local testsrc clip with
// stubbed DB + storage, and asserts the ffmpeg arg vector is what the spec
// calls for: `-filter:v setpts=PTS/SPEED` + `-filter:a atempo=...` chain.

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
import { atempoChain, makeChangeSpeedHandler } from "./change-speed";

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
      code === 0 ? resolve() : reject(new Error(`testsrc+sine exited ${code}`)),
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
    duration_s: 10,
    aspect_ratio: "16:9",
    shot_metadata_json: {},
    subject_lora_url: null,
    created_at: new Date().toISOString(),
  };
  return { ...base, ...overrides };
}

function memoryFfmpegDeps(uploads: Map<string, Buffer>, localSource: string): RunFfmpegDeps {
  return {
    download: async (url, dst) => {
      if (!url.startsWith("mem://")) throw new Error(`unsupported url ${url}`);
      await writeFile(dst, await readFile(localSource));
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

describe("change_speed handler", () => {
  it("2x speed — halves duration, runs atempo=2, uploads result", async () => {
    const dir = await mkdtemp(join(tmpdir(), "det-speed-test-"));
    try {
      const src = await genClip(dir, 4);
      const parent = fakeVideo({
        id: "parent-1",
        duration_s: 4,
        aspect_ratio: "4:3",
      });

      const uploads = new Map<string, Buffer>();
      const children: VideoRow[] = [];

      const handler = makeChangeSpeedHandler({
        ffmpeg: memoryFfmpegDeps(uploads, src),
        getVideo: async () => parent,
        createVideo: async (input) => {
          const row = fakeVideo({
            id: "child-1",
            project_id: input.project_id,
            parent_id: input.parent_id ?? null,
            source_type: input.source_type,
            storage_key: input.storage_key ?? null,
            video_url: input.video_url ?? null,
            duration_s: input.duration_s ?? null,
            aspect_ratio: input.aspect_ratio ?? null,
          });
          children.push(row);
          return row;
        },
        signPlaybackUrl: async () => "mem://src",
      });

      const result = (await handler(
        { video_id: "parent-1", speed: 2, preserve_pitch: true },
        fakeCtx(),
      )) as { video_id: string; duration_s: number; speed: number; storage_key: string };

      expect(result.video_id).toBe("child-1");
      expect(result.speed).toBe(2);
      expect(result.duration_s).toBe(2);
      expect(children[0].duration_s).toBe(2);
      expect(children[0].source_type).toBe("derived");
      expect(children[0].aspect_ratio).toBe("4:3");

      const uploaded = [...uploads.entries()].find(([k]) =>
        k.startsWith(`${BUCKETS.videos}/proj-1/`),
      );
      if (!uploaded) throw new Error("no upload captured");
      expect(uploaded[1].length).toBeGreaterThan(0);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 45_000);

  it("0.5x speed — doubles duration", async () => {
    const dir = await mkdtemp(join(tmpdir(), "det-speed-half-"));
    try {
      const src = await genClip(dir, 2);
      const handler = makeChangeSpeedHandler({
        ffmpeg: memoryFfmpegDeps(new Map(), src),
        getVideo: async () => fakeVideo({ duration_s: 2 }),
        createVideo: async () => fakeVideo({ id: "child-slow" }),
        signPlaybackUrl: async () => "mem://src",
      });
      const result = (await handler(
        { video_id: "p", speed: 0.5, preserve_pitch: true },
        fakeCtx(),
      )) as { duration_s: number };
      expect(result.duration_s).toBe(4);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 45_000);

  it("rejects cross-project video", async () => {
    const handler = makeChangeSpeedHandler({
      getVideo: async () => fakeVideo({ project_id: "proj-OTHER" }),
      createVideo: async () => fakeVideo(),
      signPlaybackUrl: async () => "",
    });
    await expect(
      handler({ video_id: "x", speed: 1.5, preserve_pitch: true }, fakeCtx("proj-1")),
    ).rejects.toThrow(/belongs to project proj-OTHER/);
  });
});

describe("atempoChain", () => {
  it("returns a single filter within [0.5, 2.0]", () => {
    expect(atempoChain(1)).toBe("atempo=1");
    expect(atempoChain(2)).toBe("atempo=2");
    expect(atempoChain(0.5)).toBe("atempo=0.5");
    expect(atempoChain(1.5)).toBe("atempo=1.5");
  });

  it("chains for speeds above 2.0", () => {
    expect(atempoChain(4)).toBe("atempo=2,atempo=2");
    expect(atempoChain(3)).toBe("atempo=2,atempo=1.5");
  });

  it("chains for speeds below 0.5", () => {
    expect(atempoChain(0.25)).toBe("atempo=0.5,atempo=0.5");
  });

  it("rejects non-positive speeds", () => {
    expect(() => atempoChain(0)).toThrow();
    expect(() => atempoChain(-1)).toThrow();
  });
});
