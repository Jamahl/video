// DET-4 unit test. Runs real ffmpeg on two locally-generated testsrc clips
// to prove the filter_complex graph + -map [v] -map [a] path works and the
// derived child row links parent_id to the first input.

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
import { buildFilterComplex, makeConcatHandler } from "./concat";

async function genClip(
  path: string,
  seconds: number,
  size: string,
  freqHz: number,
): Promise<void> {
  const bin = ffmpegStaticPath;
  if (!bin) throw new Error("ffmpeg-static missing");
  await new Promise<void>((resolve, reject) => {
    const proc = spawn(
      bin,
      [
        "-y",
        "-f",
        "lavfi",
        "-i",
        `testsrc=duration=${seconds}:size=${size}:rate=10`,
        "-f",
        "lavfi",
        "-i",
        `sine=frequency=${freqHz}:duration=${seconds}`,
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

function inMemoryFfmpegDeps(
  uploads: Map<string, Buffer>,
  sources: Record<string, string>,
): RunFfmpegDeps {
  return {
    download: async (url, dst) => {
      // url is "mem://<id>" — look up the local source path by id.
      const id = url.replace(/^mem:\/\//, "");
      const src = sources[id];
      if (!src) throw new Error(`no src for ${url}`);
      await writeFile(dst, await readFile(src));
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

describe("concat handler", () => {
  it("concatenates two mismatched-resolution clips and creates a derived child", async () => {
    const dir = await mkdtemp(join(tmpdir(), "det-concat-test-"));
    try {
      const a = join(dir, "a.mp4");
      const b = join(dir, "b.mp4");
      // Two different source resolutions so we prove the scale+pad path.
      await genClip(a, 2, "640x360", 440);
      await genClip(b, 2, "320x320", 660);

      const v1 = fakeVideo({
        id: "v1",
        storage_key: "videos/proj-1/a.mp4",
        duration_s: 2,
        aspect_ratio: "16:9",
      });
      const v2 = fakeVideo({
        id: "v2",
        storage_key: "videos/proj-1/b.mp4",
        duration_s: 2,
        aspect_ratio: "1:1",
      });

      const uploads = new Map<string, Buffer>();
      const children: VideoRow[] = [];

      const handler = makeConcatHandler({
        ffmpeg: inMemoryFfmpegDeps(uploads, { "v1": a, "v2": b }),
        getVideo: async (id) => (id === "v1" ? v1 : id === "v2" ? v2 : null),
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
        signPlaybackUrl: async (key) => `mem://${key.endsWith("a.mp4") ? "v1" : "v2"}`,
      });

      const result = (await handler(
        { video_ids: ["v1", "v2"] },
        fakeCtx(),
      )) as {
        video_id: string;
        parent_id: string;
        duration_s: number;
        aspect_ratio: string;
        storage_key: string;
        clip_count: number;
      };

      expect(result.video_id).toBe("child-1");
      expect(result.parent_id).toBe("v1");
      expect(result.clip_count).toBe(2);
      expect(result.duration_s).toBe(4);
      expect(result.aspect_ratio).toBe("16:9");
      expect(result.storage_key.startsWith(`${BUCKETS.videos}/proj-1/`)).toBe(true);

      expect(children).toHaveLength(1);
      expect(children[0].parent_id).toBe("v1");
      expect(children[0].source_type).toBe("derived");
      expect(children[0].aspect_ratio).toBe("16:9");

      const uploaded = [...uploads.entries()].find(([k]) =>
        k.startsWith(`${BUCKETS.videos}/proj-1/`),
      );
      if (!uploaded) throw new Error("no upload captured");
      expect(uploaded[1].length).toBeGreaterThan(0);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 90_000);

  it("rejects when a video_id is missing", async () => {
    const handler = makeConcatHandler({
      getVideo: async () => null,
      createVideo: async () => fakeVideo(),
      signPlaybackUrl: async () => "",
    });
    await expect(
      handler({ video_ids: ["missing", "also-missing"] }, fakeCtx()),
    ).rejects.toThrow(/not found/);
  });

  it("rejects a cross-project video_id", async () => {
    const handler = makeConcatHandler({
      getVideo: async (id) =>
        id === "v1"
          ? fakeVideo({ id: "v1" })
          : fakeVideo({ id: "v2", project_id: "proj-OTHER" }),
      createVideo: async () => fakeVideo(),
      signPlaybackUrl: async () => "",
    });
    await expect(
      handler({ video_ids: ["v1", "v2"] }, fakeCtx("proj-1")),
    ).rejects.toThrow(/belongs to project proj-OTHER/);
  });

  it("propagates null duration when any input lacks duration_s", async () => {
    const dir = await mkdtemp(join(tmpdir(), "det-concat-null-"));
    try {
      const a = join(dir, "a.mp4");
      const b = join(dir, "b.mp4");
      await genClip(a, 1, "320x240", 440);
      await genClip(b, 1, "320x240", 660);
      const v1 = fakeVideo({ id: "v1", duration_s: 1 });
      const v2 = fakeVideo({ id: "v2", duration_s: null });
      const handler = makeConcatHandler({
        ffmpeg: inMemoryFfmpegDeps(new Map(), { v1: a, v2: b }),
        getVideo: async (id) => (id === "v1" ? v1 : v2),
        createVideo: async () => fakeVideo({ id: "c" }),
        signPlaybackUrl: async () => "mem://v1",
      });
      const result = (await handler(
        { video_ids: ["v1", "v2"] },
        fakeCtx(),
      )) as { duration_s: number | null };
      expect(result.duration_s).toBeNull();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 90_000);
});

describe("buildFilterComplex", () => {
  it("builds a 2-way v+a concat graph with scale+pad + audio normalization", () => {
    const g = buildFilterComplex(2, 1920, 1080);
    expect(g).toContain(
      "[0:v]scale=1920:1080:force_original_aspect_ratio=decrease,pad=1920:1080:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=30,format=yuv420p[v0]",
    );
    expect(g).toContain("[0:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo[a0]");
    expect(g).toContain("[1:v]scale=1920:1080");
    expect(g).toContain("[v0][a0][v1][a1]concat=n=2:v=1:a=1[v][a]");
  });

  it("scales to N inputs", () => {
    const g = buildFilterComplex(4, 1080, 1920);
    expect(g).toContain("[3:v]scale=1080:1920");
    expect(g).toContain("[v0][a0][v1][a1][v2][a2][v3][a3]concat=n=4:v=1:a=1[v][a]");
  });

  it("rejects n < 2", () => {
    expect(() => buildFilterComplex(1, 1, 1)).toThrow();
  });
});
