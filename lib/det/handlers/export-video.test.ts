// DET-11 unit test. Runs real ffmpeg encoding in both containers + asserts
// the exports bucket destination and PRD-contract return shape.

import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { describe, it, expect } from "vitest";

import ffmpegStaticPath from "ffmpeg-static";

import { BUCKETS, SIGNED_URL_TTL_SECONDS } from "@/lib/clients/supabase";
import type { RunFfmpegDeps } from "@/lib/det/ffmpeg";
import type { HandlerContext } from "@/lib/tools/dispatch";
import type { VideoRow } from "@/lib/repo/videos";
import {
  buildCodecArgs,
  buildFilterChain,
  makeExportVideoHandler,
} from "./export-video";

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
        `testsrc=duration=${seconds}:size=1280x720:rate=15`,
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

function memoryDeps(uploads: Map<string, Buffer>, parentSrc: string, ttlRef: { ttl: number }): RunFfmpegDeps {
  return {
    download: async (url, dst) => {
      if (!url.startsWith("mem://")) throw new Error(`unsupported url ${url}`);
      await writeFile(dst, await readFile(parentSrc));
    },
    upload: async (bucket, key, src) => {
      uploads.set(`${bucket}/${key}`, await readFile(src));
    },
    sign: async (bucket, key, ttl) => {
      ttlRef.ttl = ttl;
      return `mem://${bucket}/${key}?ttl=${ttl}`;
    },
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

describe("export_video handler", () => {
  it("mp4 path: encodes H.264, writes to exports bucket, signs 24h TTL", async () => {
    const dir = await mkdtemp(join(tmpdir(), "det-export-mp4-"));
    try {
      const src = await genClip(dir, 1.5);
      const uploads = new Map<string, Buffer>();
      const ttlRef = { ttl: 0 };
      const handler = makeExportVideoHandler({
        ffmpeg: memoryDeps(uploads, src, ttlRef),
        getVideo: async () => fakeVideo({ id: "p", duration_s: 1.5 }),
        signPlaybackUrl: async () => "mem://src",
      });

      const result = (await handler(
        {
          video_id: "p",
          container: "mp4",
          max_width: 720,
          bitrate_kbps: 4000,
        },
        fakeCtx(),
      )) as {
        download_url: string;
        size_mb: number;
        container: string;
        storage_key: string;
        aspect_ratio: string | null;
      };

      expect(result.container).toBe("mp4");
      expect(result.size_mb).toBeGreaterThan(0);
      expect(result.storage_key.startsWith(`${BUCKETS.exports}/proj-1/`)).toBe(true);
      expect(result.storage_key.endsWith(".mp4")).toBe(true);
      expect(result.aspect_ratio).toBeNull();
      expect(result.download_url).toContain(`ttl=${SIGNED_URL_TTL_SECONDS.exports}`);
      expect(ttlRef.ttl).toBe(SIGNED_URL_TTL_SECONDS.exports);

      const uploaded = [...uploads.entries()].find(([k]) =>
        k.startsWith(`${BUCKETS.exports}/proj-1/`),
      );
      if (!uploaded) throw new Error("no upload captured");
      expect(uploaded[0].endsWith(".mp4")).toBe(true);
      expect(uploaded[1].length).toBeGreaterThan(0);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 120_000);

  it("webm path: encodes VP9 + Opus into exports bucket", async () => {
    const dir = await mkdtemp(join(tmpdir(), "det-export-webm-"));
    try {
      const src = await genClip(dir, 1);
      const uploads = new Map<string, Buffer>();
      const handler = makeExportVideoHandler({
        ffmpeg: memoryDeps(uploads, src, { ttl: 0 }),
        getVideo: async () => fakeVideo({ duration_s: 1 }),
        signPlaybackUrl: async () => "mem://src",
      });

      const result = (await handler(
        {
          video_id: "p",
          container: "webm",
          max_width: 720,
          bitrate_kbps: 2000,
        },
        fakeCtx(),
      )) as { container: string; storage_key: string };
      expect(result.container).toBe("webm");
      expect(result.storage_key.endsWith(".webm")).toBe(true);
      const uploaded = [...uploads.entries()].find(([k]) =>
        k.startsWith(`${BUCKETS.exports}/`),
      );
      if (!uploaded) throw new Error("no upload captured");
      expect(uploaded[0].endsWith(".webm")).toBe(true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 180_000);

  it("applies aspect_ratio reframe when supplied", async () => {
    const dir = await mkdtemp(join(tmpdir(), "det-export-reframe-"));
    try {
      const src = await genClip(dir, 1);
      const handler = makeExportVideoHandler({
        ffmpeg: memoryDeps(new Map(), src, { ttl: 0 }),
        getVideo: async () => fakeVideo({ duration_s: 1 }),
        signPlaybackUrl: async () => "mem://src",
      });
      const result = (await handler(
        {
          video_id: "p",
          container: "mp4",
          aspect_ratio: "9:16",
          max_width: 720,
          bitrate_kbps: 4000,
        },
        fakeCtx(),
      )) as { aspect_ratio: string | null };
      expect(result.aspect_ratio).toBe("9:16");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 120_000);

  it("rejects a cross-project video_id", async () => {
    const handler = makeExportVideoHandler({
      getVideo: async () => fakeVideo({ project_id: "proj-OTHER" }),
      signPlaybackUrl: async () => "",
    });
    await expect(
      handler(
        { video_id: "x", container: "mp4", max_width: 720, bitrate_kbps: 4000 },
        fakeCtx("proj-1"),
      ),
    ).rejects.toThrow(/belongs to project proj-OTHER/);
  });

  it("rejects videos with no storage_key", async () => {
    const handler = makeExportVideoHandler({
      getVideo: async () => fakeVideo({ storage_key: null }),
      signPlaybackUrl: async () => "",
    });
    await expect(
      handler(
        { video_id: "x", container: "mp4", max_width: 720, bitrate_kbps: 4000 },
        fakeCtx(),
      ),
    ).rejects.toThrow(/has no storage_key/);
  });
});

describe("buildFilterChain", () => {
  it("scales to min(iw, max_width) with even height when no aspect is set", () => {
    expect(buildFilterChain(1080, undefined)).toBe("scale='min(iw\\,1080)':-2");
  });
  it("prepends a center-crop to the cap when aspect_ratio is set", () => {
    const f = buildFilterChain(720, "9:16");
    expect(f.startsWith("crop='min(iw\\,ih*0.5625)'")).toBe(true);
    expect(f.endsWith(",scale='min(iw\\,720)':-2")).toBe(true);
  });
});

describe("buildCodecArgs", () => {
  it("mp4 → libx264 + aac with bitrate + bufsize", () => {
    const args = buildCodecArgs("mp4", 6000);
    expect(args).toContain("libx264");
    expect(args).toContain("aac");
    expect(args).toContain("6000k");
    expect(args).toContain("12000k"); // bufsize = 2 × bitrate
  });
  it("webm → libvpx-vp9 + libopus", () => {
    const args = buildCodecArgs("webm", 3000);
    expect(args).toContain("libvpx-vp9");
    expect(args).toContain("libopus");
    expect(args).toContain("3000k");
  });
});
