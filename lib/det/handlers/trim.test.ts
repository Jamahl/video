// DET-2 unit test.
// Exercises the real ffmpeg-static binary against a locally-generated
// testsrc clip. Stubs DB + storage through the handler deps injection.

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
import type { LongJobMessage } from "@/lib/tools/types";
import { makeTrimHandler } from "./trim";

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
      if (url.startsWith("mem://")) {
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

type FakeCtx = HandlerContext & { events: LongJobMessage[] };

function fakeCtx(overrides: Partial<HandlerContext> = {}): FakeCtx {
  const events: LongJobMessage[] = [];
  const ctx: HandlerContext = {
    project_id: overrides.project_id ?? "proj-1",
    video_id: overrides.video_id,
    request_id: overrides.request_id ?? "req-1",
    job_id: overrides.job_id ?? "job-1",
    signal: overrides.signal,
    emitStage: async (stage, opts) => {
      events.push({
        job_id: "job-1",
        tool_name: "trim",
        event: "stage",
        stage,
        ...opts,
      });
    },
  };
  return Object.assign(ctx, { events }) as FakeCtx;
}

describe("trim handler", () => {
  it("trims the parent, creates a derived child row, and emits stage events", async () => {
    const dir = await mkdtemp(join(tmpdir(), "det-trim-test-"));
    try {
      const src = await genClip(dir, 6);
      const parent = fakeVideo({
        id: "parent-1",
        storage_key: "videos/proj-1/src.mp4",
        duration_s: 6,
        aspect_ratio: "4:3",
      });

      const uploads = new Map<string, Buffer>();
      const children: VideoRow[] = [];

      const handler = makeTrimHandler({
        ffmpeg: memoryFfmpegDeps(uploads, src),
        getVideo: async (id) => {
          expect(id).toBe("parent-1");
          return parent;
        },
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

      const ctx = fakeCtx();
      const result = (await handler(
        { video_id: "parent-1", start_s: 1, end_s: 4 },
        ctx,
      )) as { video_id: string; video_url: string; parent_id: string; duration_s: number; storage_key: string };

      expect(result.video_id).toBe("child-1");
      expect(result.parent_id).toBe("parent-1");
      expect(result.duration_s).toBe(3);
      expect(result.video_url).toMatch(/^mem:\/\/videos\/proj-1\//);
      expect(result.storage_key.startsWith(`${BUCKETS.videos}/proj-1/`)).toBe(true);

      expect(children).toHaveLength(1);
      const child = children[0];
      expect(child.parent_id).toBe("parent-1");
      expect(child.source_type).toBe("derived");
      expect(child.aspect_ratio).toBe("4:3");

      const uploaded = [...uploads.entries()].find(([k]) =>
        k.startsWith(`${BUCKETS.videos}/proj-1/`),
      );
      if (!uploaded) throw new Error("no upload captured");
      expect(uploaded[1].length).toBeGreaterThan(0);

      const stages = ctx.events.map((e) => e.stage);
      expect(stages).toEqual(["downloading", "running", "running"]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 30_000);

  it("rejects when end_s <= start_s", async () => {
    const handler = makeTrimHandler({
      getVideo: async () => fakeVideo(),
      createVideo: async () => fakeVideo(),
      signPlaybackUrl: async () => "",
    });
    await expect(
      handler({ video_id: "x", start_s: 5, end_s: 5 }, fakeCtx()),
    ).rejects.toThrow(/must be greater than/);
  });

  it("rejects videos with no storage_key", async () => {
    const handler = makeTrimHandler({
      getVideo: async () => fakeVideo({ storage_key: null }),
      createVideo: async () => fakeVideo(),
      signPlaybackUrl: async () => "",
    });
    await expect(
      handler({ video_id: "x", start_s: 0, end_s: 2 }, fakeCtx()),
    ).rejects.toThrow(/has no storage_key/);
  });

  it("rejects a cross-project video_id", async () => {
    const handler = makeTrimHandler({
      getVideo: async () => fakeVideo({ project_id: "proj-OTHER" }),
      createVideo: async () => fakeVideo(),
      signPlaybackUrl: async () => "",
    });
    await expect(
      handler({ video_id: "x", start_s: 0, end_s: 2 }, fakeCtx({ project_id: "proj-1" })),
    ).rejects.toThrow(/belongs to project proj-OTHER/);
  });
});
