// DET-10 unit test. Runs real ffmpeg against a 16:9 testsrc clip for each
// mode + stubs Florence-2 for the tracking path.

import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { describe, it, expect } from "vitest";

import ffmpegStaticPath from "ffmpeg-static";

import type { RunFfmpegDeps } from "@/lib/det/ffmpeg";
import type { HandlerContext } from "@/lib/tools/dispatch";
import type { VideoRow } from "@/lib/repo/videos";
import { makeChangeAspectRatioHandler } from "./change-aspect-ratio";

async function gen169Clip(dir: string, seconds: number): Promise<string> {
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
        `testsrc=duration=${seconds}:size=1280x720:rate=15`,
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
    duration_s: 2,
    aspect_ratio: "16:9",
    shot_metadata_json: {},
    subject_lora_url: null,
    created_at: new Date().toISOString(),
  };
  return { ...base, ...overrides };
}

function memoryDeps(uploads: Map<string, Buffer>, parentSrc: string): RunFfmpegDeps {
  return {
    download: async (url, dst) => {
      if (!url.startsWith("mem://")) throw new Error(`unsupported url ${url}`);
      await writeFile(dst, await readFile(parentSrc));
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

describe("change_aspect_ratio handler", () => {
  it("crop mode: reframes 16:9 → 9:16 and creates a derived child", async () => {
    const dir = await mkdtemp(join(tmpdir(), "det-reframe-crop-"));
    try {
      const src = await gen169Clip(dir, 1.5);
      const parent = fakeVideo({ id: "parent-1", duration_s: 1.5 });
      const uploads = new Map<string, Buffer>();
      const children: VideoRow[] = [];

      const handler = makeChangeAspectRatioHandler({
        ffmpeg: memoryDeps(uploads, src),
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
        { video_id: "parent-1", target: "9:16", mode: "crop" },
        fakeCtx(),
      )) as {
        video_id: string;
        mode: string;
        target: string;
        trajectory: unknown[];
      };

      expect(result.video_id).toBe("child-1");
      expect(result.mode).toBe("crop");
      expect(result.target).toBe("9:16");
      expect(result.trajectory).toEqual([]);
      expect(children[0].aspect_ratio).toBe("9:16");
      expect(children[0].source_type).toBe("derived");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 60_000);

  it("pad mode: letterboxes 16:9 → 9:16", async () => {
    const dir = await mkdtemp(join(tmpdir(), "det-reframe-pad-"));
    try {
      const src = await gen169Clip(dir, 1);
      const handler = makeChangeAspectRatioHandler({
        ffmpeg: memoryDeps(new Map(), src),
        getVideo: async () => fakeVideo({ duration_s: 1 }),
        createVideo: async () => fakeVideo({ id: "c-pad" }),
        signPlaybackUrl: async () => "mem://src",
      });
      const result = (await handler(
        { video_id: "p", target: "9:16", mode: "pad" },
        fakeCtx(),
      )) as { mode: string };
      expect(result.mode).toBe("pad");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 60_000);

  it("tracking_reframe: detects focal subject at N keyframes and pans", async () => {
    const dir = await mkdtemp(join(tmpdir(), "det-reframe-track-"));
    try {
      const src = await gen169Clip(dir, 2);
      const handler = makeChangeAspectRatioHandler({
        ffmpeg: memoryDeps(new Map(), src),
        getVideo: async () => fakeVideo({ duration_s: 2 }),
        createVideo: async () => fakeVideo({ id: "c-track" }),
        signPlaybackUrl: async () => "mem://src",
        tracking: {
          // Simulated subject pan — linearly from left to right across the clip.
          ground: async (_url, _text, t) => ({
            bbox: {
              x1: 200 + t * 300,
              y1: 200,
              x2: 600 + t * 300,
              y2: 600,
            },
            confidence: 1,
            frameWidthPx: 1280,
          }),
        },
      });
      const result = (await handler(
        {
          video_id: "p",
          target: "9:16",
          mode: "tracking_reframe",
          focal_subject: "person",
        },
        fakeCtx(),
      )) as {
        mode: string;
        trajectory: Array<{ t: number; xPct: number }>;
        tracking_fallback: boolean;
      };
      expect(result.mode).toBe("tracking_reframe");
      expect(result.trajectory.length).toBeGreaterThan(1);
      expect(result.tracking_fallback).toBe(false);
      // Monotonically increasing xPct confirms the simulated left-to-right pan.
      for (let i = 1; i < result.trajectory.length; i++) {
        expect(result.trajectory[i].xPct).toBeGreaterThan(
          result.trajectory[i - 1].xPct,
        );
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 60_000);

  it("tracking_reframe: falls back to center crop when every keyframe misses", async () => {
    const dir = await mkdtemp(join(tmpdir(), "det-reframe-fallback-"));
    try {
      const src = await gen169Clip(dir, 1);
      const handler = makeChangeAspectRatioHandler({
        ffmpeg: memoryDeps(new Map(), src),
        getVideo: async () => fakeVideo({ duration_s: 1 }),
        createVideo: async () => fakeVideo({ id: "c-fb" }),
        signPlaybackUrl: async () => "mem://src",
        tracking: {
          ground: async () => ({ bbox: null, confidence: 0, frameWidthPx: 1280 }),
        },
      });
      const result = (await handler(
        {
          video_id: "p",
          target: "9:16",
          mode: "tracking_reframe",
          focal_subject: "ghost",
        },
        fakeCtx(),
      )) as { tracking_fallback: boolean; trajectory: unknown[] };
      expect(result.tracking_fallback).toBe(true);
      expect(result.trajectory).toEqual([]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 60_000);

  it("rejects tracking_reframe without focal_subject", async () => {
    const handler = makeChangeAspectRatioHandler({
      getVideo: async () => fakeVideo(),
      createVideo: async () => fakeVideo(),
      signPlaybackUrl: async () => "",
    });
    await expect(
      handler(
        { video_id: "x", target: "9:16", mode: "tracking_reframe" },
        fakeCtx(),
      ),
    ).rejects.toThrow(/requires a focal_subject/);
  });

  it("rejects a cross-project video_id", async () => {
    const handler = makeChangeAspectRatioHandler({
      getVideo: async () => fakeVideo({ project_id: "proj-OTHER" }),
      createVideo: async () => fakeVideo(),
      signPlaybackUrl: async () => "",
    });
    await expect(
      handler(
        { video_id: "x", target: "1:1", mode: "crop" },
        fakeCtx("proj-1"),
      ),
    ).rejects.toThrow(/belongs to project proj-OTHER/);
  });
});
