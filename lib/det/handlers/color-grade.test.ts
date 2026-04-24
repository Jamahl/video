// DET-9 unit test. Runs real ffmpeg lut3d against a testsrc clip for every
// preset + stubbed DB/sign.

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
import { LUT_PRESETS } from "@/lib/det/luts/generate";
import { makeColorGradeHandler } from "./color-grade";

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

describe("color_grade handler", () => {
  it("grades a clip with the warm preset and emits a derived child row", async () => {
    const dir = await mkdtemp(join(tmpdir(), "det-grade-test-"));
    try {
      const src = await genClip(dir, 1.5);
      const parent = fakeVideo({ id: "parent-1", duration_s: 1.5 });
      const uploads = new Map<string, Buffer>();
      const children: VideoRow[] = [];

      const handler = makeColorGradeHandler({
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
          });
          children.push(row);
          return row;
        },
        signPlaybackUrl: async () => "mem://src",
      });

      const result = (await handler(
        { video_id: "parent-1", preset: "warm" },
        fakeCtx(),
      )) as {
        video_id: string;
        parent_id: string;
        preset: string;
        storage_key: string;
      };

      expect(result.video_id).toBe("child-1");
      expect(result.parent_id).toBe("parent-1");
      expect(result.preset).toBe("warm");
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
  }, 60_000);

  it("runs every preset end-to-end through ffmpeg lut3d", async () => {
    const dir = await mkdtemp(join(tmpdir(), "det-grade-matrix-"));
    try {
      const src = await genClip(dir, 1);
      const parent = fakeVideo({ id: "p", duration_s: 1 });
      for (const preset of LUT_PRESETS) {
        const handler = makeColorGradeHandler({
          ffmpeg: memoryDeps(new Map(), src),
          getVideo: async () => parent,
          createVideo: async () => fakeVideo({ id: `c-${preset}` }),
          signPlaybackUrl: async () => "mem://src",
        });
        const result = (await handler(
          { video_id: "p", preset },
          fakeCtx(),
        )) as { preset: string; video_id: string };
        expect(result.preset).toBe(preset);
        expect(result.video_id).toBe(`c-${preset}`);
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 240_000);

  it("rejects a cross-project video_id", async () => {
    const handler = makeColorGradeHandler({
      getVideo: async () => fakeVideo({ project_id: "proj-OTHER" }),
      createVideo: async () => fakeVideo(),
      signPlaybackUrl: async () => "",
    });
    await expect(
      handler({ video_id: "x", preset: "warm" }, fakeCtx("proj-1")),
    ).rejects.toThrow(/belongs to project proj-OTHER/);
  });

  it("rejects when video has no storage_key", async () => {
    const handler = makeColorGradeHandler({
      getVideo: async () => fakeVideo({ storage_key: null }),
      createVideo: async () => fakeVideo(),
      signPlaybackUrl: async () => "",
    });
    await expect(
      handler({ video_id: "x", preset: "noir" }, fakeCtx()),
    ).rejects.toThrow(/has no storage_key/);
  });
});
