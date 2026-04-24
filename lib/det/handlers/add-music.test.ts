// DET-8a unit test. Runs real ffmpeg with a synthesised vibe track +
// testsrc clip through the full ducking filter graph.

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
import { musicStorageKey } from "@/lib/det/audio/library";
import { musicLavfiFilter } from "@/lib/det/audio/synth";
import {
  buildMusicFilter,
  dbToLinear,
  makeAddMusicHandler,
} from "./add-music";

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

async function genMusicMp3(dir: string, vibe: "upbeat" | "chill", seconds: number): Promise<string> {
  const bin = ffmpegStaticPath;
  if (!bin) throw new Error("ffmpeg-static missing");
  const path = join(dir, `${vibe}.mp3`);
  await new Promise<void>((resolve, reject) => {
    const proc = spawn(
      bin,
      [
        "-y",
        "-filter_complex",
        musicLavfiFilter(vibe, seconds),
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
      code === 0 ? resolve() : reject(new Error(`music exited ${code}`)),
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
  musicSrc: string,
): RunFfmpegDeps {
  return {
    download: async (url, dst) => {
      if (url.startsWith("mem://videos/")) {
        await writeFile(dst, await readFile(parentSrc));
        return;
      }
      if (url.startsWith("mem://audio/")) {
        await writeFile(dst, await readFile(musicSrc));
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

describe("add_music handler", () => {
  it("mixes the vibe track with parent audio and ducks via sidechain", async () => {
    const dir = await mkdtemp(join(tmpdir(), "det-music-test-"));
    try {
      const parentSrc = await genClip(dir, 3);
      const musicSrc = await genMusicMp3(dir, "upbeat", 4);
      const parent = fakeVideo({ id: "parent-1", duration_s: 3 });

      const uploads = new Map<string, Buffer>();
      const children: VideoRow[] = [];
      const handler = makeAddMusicHandler({
        ffmpeg: memoryDeps(uploads, parentSrc, musicSrc),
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
        signPlaybackUrl: async (key) => `mem://${key}`,
      });

      const result = (await handler(
        { video_id: "parent-1", vibe: "upbeat", volume_db: -12, duck_voice: true },
        fakeCtx(),
      )) as {
        video_id: string;
        parent_id: string;
        duration_s: number;
        vibe: string;
        ducked: boolean;
        storage_key: string;
      };

      expect(result.video_id).toBe("child-1");
      expect(result.parent_id).toBe("parent-1");
      expect(result.duration_s).toBe(3);
      expect(result.vibe).toBe("upbeat");
      expect(result.ducked).toBe(true);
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
  }, 120_000);

  it("runs the no-duck path without a sidechain filter", async () => {
    const dir = await mkdtemp(join(tmpdir(), "det-music-noduck-"));
    try {
      const parentSrc = await genClip(dir, 2);
      const musicSrc = await genMusicMp3(dir, "chill", 3);
      const parent = fakeVideo({ id: "p", duration_s: 2 });
      const handler = makeAddMusicHandler({
        ffmpeg: memoryDeps(new Map(), parentSrc, musicSrc),
        getVideo: async () => parent,
        createVideo: async () => fakeVideo({ id: "c" }),
        signPlaybackUrl: async (key) => `mem://${key}`,
      });
      const result = (await handler(
        { video_id: "p", vibe: "chill", volume_db: -18, duck_voice: false },
        fakeCtx(),
      )) as { ducked: boolean };
      expect(result.ducked).toBe(false);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 60_000);

  it("rejects when parent duration_s is missing", async () => {
    const handler = makeAddMusicHandler({
      getVideo: async () => fakeVideo({ duration_s: null }),
      createVideo: async () => fakeVideo(),
      signPlaybackUrl: async (key) => `mem://${key}`,
    });
    await expect(
      handler(
        { video_id: "x", vibe: "upbeat", volume_db: -12, duck_voice: true },
        fakeCtx(),
      ),
    ).rejects.toThrow(/duration_s is missing/);
  });

  it("rejects a cross-project video_id", async () => {
    const handler = makeAddMusicHandler({
      getVideo: async () => fakeVideo({ project_id: "proj-OTHER" }),
      createVideo: async () => fakeVideo(),
      signPlaybackUrl: async () => "",
    });
    await expect(
      handler(
        { video_id: "x", vibe: "upbeat", volume_db: -12, duck_voice: true },
        fakeCtx("proj-1"),
      ),
    ).rejects.toThrow(/belongs to project proj-OTHER/);
  });

  it("signs the vibe track from its canonical library storage_key", async () => {
    const signed: string[] = [];
    const handler = makeAddMusicHandler({
      getVideo: async () => fakeVideo({ duration_s: 2 }),
      createVideo: async () => fakeVideo({ id: "c" }),
      signPlaybackUrl: async (key) => {
        signed.push(key);
        return `mem://${key}`;
      },
      ffmpeg: {
        download: async () => undefined,
        upload: async () => undefined,
        sign: async () => "mem://x",
      },
    });
    // Handler will fail on ffmpeg but we only care about the signed keys.
    await handler(
      { video_id: "p", vibe: "trap", volume_db: -12, duck_voice: true },
      fakeCtx(),
    ).catch(() => undefined);
    expect(signed).toContain(musicStorageKey("trap"));
  });
});

describe("buildMusicFilter", () => {
  it("includes the sidechaincompress node when duck=true", () => {
    const g = buildMusicFilter({ durationS: 5, musicGain: 0.5, duck: true });
    expect(g).toContain("sidechaincompress=threshold=0.05:ratio=8");
    expect(g).toContain("[music_ducked]");
    expect(g).toContain("asplit=2[voice0][voice1]");
    expect(g).toContain("volume=0.5");
    expect(g).toContain("atrim=end=5");
  });

  it("omits sidechain when duck=false", () => {
    const g = buildMusicFilter({ durationS: 5, musicGain: 0.5, duck: false });
    expect(g).not.toContain("sidechaincompress");
    expect(g).toContain("amix=inputs=2:duration=first");
  });
});

describe("dbToLinear", () => {
  it("converts dB to amplitude (10^(db/20))", () => {
    expect(dbToLinear(0)).toBeCloseTo(1, 5);
    expect(dbToLinear(-6)).toBeCloseTo(0.5012, 3);
    expect(dbToLinear(-12)).toBeCloseTo(0.2512, 3);
    expect(dbToLinear(-20)).toBeCloseTo(0.1, 3);
  });
});
