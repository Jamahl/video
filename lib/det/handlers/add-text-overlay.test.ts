// DET-7 unit test. Runs real ffmpeg against a testsrc clip + drawtext +
// stubbed DB/sign. Verifies one burn per style + animation combo.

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
import { makeAddTextOverlayHandler } from "./add-text-overlay";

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

describe("add_text_overlay handler", () => {
  it("burns a hook-style overlay onto the clip and creates a derived child", async () => {
    const dir = await mkdtemp(join(tmpdir(), "det-overlay-test-"));
    try {
      const src = await genClip(dir, 3);
      const parent = fakeVideo({ id: "parent-1", duration_s: 3 });
      const uploads = new Map<string, Buffer>();
      const children: VideoRow[] = [];

      const handler = makeAddTextOverlayHandler({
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
        {
          video_id: "parent-1",
          text: "Hook line here",
          start_s: 0.5,
          end_s: 2.5,
          position: "top",
          style: "hook",
          animation: "fade",
        },
        fakeCtx(),
      )) as {
        video_id: string;
        parent_id: string;
        style: string;
        animation: string;
        window_s: [number, number];
        storage_key: string;
      };

      expect(result.video_id).toBe("child-1");
      expect(result.parent_id).toBe("parent-1");
      expect(result.style).toBe("hook");
      expect(result.animation).toBe("fade");
      expect(result.window_s).toEqual([0.5, 2.5]);
      expect(result.storage_key.startsWith(`${BUCKETS.videos}/proj-1/`)).toBe(true);
      expect(children[0].parent_id).toBe("parent-1");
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

  it("runs each style × animation combination end-to-end", async () => {
    const dir = await mkdtemp(join(tmpdir(), "det-overlay-matrix-"));
    try {
      const src = await genClip(dir, 2);
      const parent = fakeVideo({ id: "p", duration_s: 2 });
      const styles = ["hook", "cta", "lower_third", "minimal"] as const;
      const animations = ["fade", "slide_up", "pop"] as const;
      for (const style of styles) {
        for (const animation of animations) {
          const handler = makeAddTextOverlayHandler({
            ffmpeg: memoryFfmpegDeps(new Map(), src),
            getVideo: async () => parent,
            createVideo: async () => fakeVideo({ id: `c-${style}-${animation}` }),
            signPlaybackUrl: async () => "mem://src",
          });
          const result = (await handler(
            {
              video_id: "p",
              text: "demo",
              start_s: 0,
              end_s: 1.8,
              position: "bottom",
              style,
              animation,
            },
            fakeCtx(),
          )) as { style: string; animation: string };
          expect(result.style).toBe(style);
          expect(result.animation).toBe(animation);
        }
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 600_000);

  it("passes text with colons / commas / quotes safely via textfile", async () => {
    const dir = await mkdtemp(join(tmpdir(), "det-overlay-escape-"));
    try {
      const src = await genClip(dir, 1.5);
      const parent = fakeVideo({ id: "p-esc", duration_s: 1.5 });
      const handler = makeAddTextOverlayHandler({
        ffmpeg: memoryFfmpegDeps(new Map(), src),
        getVideo: async () => parent,
        createVideo: async () => fakeVideo({ id: "c-esc" }),
        signPlaybackUrl: async () => "mem://src",
      });
      // Characters that are drawtext-special when passed via text=.
      const tricky = "hello: 'world', 100% — a\\b";
      const result = (await handler(
        {
          video_id: "p-esc",
          text: tricky,
          start_s: 0,
          end_s: 1,
          position: "center",
          style: "minimal",
          animation: "fade",
        },
        fakeCtx(),
      )) as { video_id: string };
      expect(result.video_id).toBe("c-esc");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 60_000);

  it("rejects end_s <= start_s", async () => {
    const handler = makeAddTextOverlayHandler({
      getVideo: async () => fakeVideo(),
      createVideo: async () => fakeVideo(),
      signPlaybackUrl: async () => "",
    });
    await expect(
      handler(
        {
          video_id: "x",
          text: "hi",
          start_s: 2,
          end_s: 2,
          position: "center",
          style: "hook",
          animation: "fade",
        },
        fakeCtx(),
      ),
    ).rejects.toThrow(/must be greater than/);
  });

  it("rejects a cross-project video_id", async () => {
    const handler = makeAddTextOverlayHandler({
      getVideo: async () => fakeVideo({ project_id: "proj-OTHER" }),
      createVideo: async () => fakeVideo(),
      signPlaybackUrl: async () => "",
    });
    await expect(
      handler(
        {
          video_id: "x",
          text: "hi",
          start_s: 0,
          end_s: 1,
          position: "center",
          style: "hook",
          animation: "fade",
        },
        fakeCtx("proj-1"),
      ),
    ).rejects.toThrow(/belongs to project proj-OTHER/);
  });
});
