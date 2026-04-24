// DET-5 unit test. Real ffmpeg on a local 6s testsrc clip, stubbed DB + sign.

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
import {
  buildSegments,
  makeSplitHandler,
  normalizePoints,
} from "./split";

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
    duration_s: 6,
    aspect_ratio: "4:3",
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

describe("split handler", () => {
  it("splits at two timestamps → 3 derived child rows with correct segment timing", async () => {
    const dir = await mkdtemp(join(tmpdir(), "det-split-test-"));
    try {
      const src = await genClip(dir, 6);
      const parent = fakeVideo({ id: "parent-1", duration_s: 6 });

      const uploads = new Map<string, Buffer>();
      const children: VideoRow[] = [];

      const handler = makeSplitHandler({
        ffmpeg: memoryFfmpegDeps(uploads, src),
        getVideo: async () => parent,
        createVideo: async (input) => {
          const row = fakeVideo({
            id: `child-${children.length}`,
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
        { video_id: "parent-1", split_points_s: [2, 4] },
        fakeCtx(),
      )) as {
        video_id: string;
        parent_id: string;
        video_ids: string[];
        segments: Array<{ video_id: string; start_s: number; duration_s: number | null }>;
      };

      expect(result.parent_id).toBe("parent-1");
      expect(result.video_ids).toHaveLength(3);
      expect(result.video_id).toBe(result.video_ids[0]);
      expect(result.segments.map((s) => [s.start_s, s.duration_s])).toEqual([
        [0, 2],
        [2, 2],
        [4, 2],
      ]);

      expect(children).toHaveLength(3);
      for (const child of children) {
        expect(child.parent_id).toBe("parent-1");
        expect(child.source_type).toBe("derived");
        expect(child.aspect_ratio).toBe("4:3");
      }

      // 3 distinct mp4 blobs in the videos bucket.
      const mp4s = [...uploads.entries()].filter(([k]) =>
        k.startsWith(`${BUCKETS.videos}/proj-1/`),
      );
      expect(mp4s).toHaveLength(3);
      for (const [, buf] of mp4s) expect(buf.length).toBeGreaterThan(0);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 45_000);

  it("handles unknown parent duration by leaving the last segment open", async () => {
    const dir = await mkdtemp(join(tmpdir(), "det-split-open-"));
    try {
      const src = await genClip(dir, 3);
      const parent = fakeVideo({ id: "parent-unknown", duration_s: null });
      const children: VideoRow[] = [];
      const handler = makeSplitHandler({
        ffmpeg: memoryFfmpegDeps(new Map(), src),
        getVideo: async () => parent,
        createVideo: async (input) => {
          const row = fakeVideo({
            id: `c${children.length}`,
            duration_s: input.duration_s ?? null,
            parent_id: input.parent_id ?? null,
            source_type: input.source_type,
          });
          children.push(row);
          return row;
        },
        signPlaybackUrl: async () => "mem://src",
      });

      const result = (await handler(
        { video_id: "parent-unknown", split_points_s: [1] },
        fakeCtx(),
      )) as { segments: Array<{ start_s: number; duration_s: number | null }> };

      expect(result.segments).toEqual([
        { video_id: expect.any(String), start_s: 0, duration_s: 1, video_url: expect.any(String), storage_key: expect.any(String) },
        { video_id: expect.any(String), start_s: 1, duration_s: null, video_url: expect.any(String), storage_key: expect.any(String) },
      ]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 30_000);

  it("rejects split_points at/after parent duration", async () => {
    const handler = makeSplitHandler({
      getVideo: async () => fakeVideo({ duration_s: 5 }),
      createVideo: async () => fakeVideo(),
      signPlaybackUrl: async () => "",
    });
    await expect(
      handler({ video_id: "p", split_points_s: [5] }, fakeCtx()),
    ).rejects.toThrow(/at\/after parent duration/);
    await expect(
      handler({ video_id: "p", split_points_s: [10] }, fakeCtx()),
    ).rejects.toThrow(/at\/after parent duration/);
  });

  it("rejects a cross-project video_id", async () => {
    const handler = makeSplitHandler({
      getVideo: async () => fakeVideo({ project_id: "proj-OTHER" }),
      createVideo: async () => fakeVideo(),
      signPlaybackUrl: async () => "",
    });
    await expect(
      handler({ video_id: "x", split_points_s: [1] }, fakeCtx("proj-1")),
    ).rejects.toThrow(/belongs to project proj-OTHER/);
  });
});

describe("normalizePoints", () => {
  it("sorts, deduplicates, and drops non-positive values", () => {
    expect(normalizePoints([4, 1, 0, 2, 4, -3, 1], 6)).toEqual([1, 2, 4]);
  });
  it("throws when empty after filtering", () => {
    expect(() => normalizePoints([0, -1], null)).toThrow(/no valid split points/);
  });
  it("rejects points >= parent duration", () => {
    expect(() => normalizePoints([5], 5)).toThrow(/at\/after/);
  });
});

describe("buildSegments", () => {
  it("builds N+1 contiguous segments from N points", () => {
    expect(buildSegments([2, 4], 6)).toEqual([
      { start_s: 0, duration_s: 2 },
      { start_s: 2, duration_s: 2 },
      { start_s: 4, duration_s: 2 },
    ]);
  });
  it("leaves the last segment open when parent duration is unknown", () => {
    expect(buildSegments([1], null)).toEqual([
      { start_s: 0, duration_s: 1 },
      { start_s: 1, duration_s: null },
    ]);
  });
});
