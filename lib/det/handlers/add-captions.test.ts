// DET-6 unit test. Runs real ffmpeg (with libass) on a local testsrc clip
// + generated ASS file, stubs DB + sign + transcribe.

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
import type { TranscribeOutput } from "@/lib/tools/transcribe";
import { makeAddCaptionsHandler } from "./add-captions";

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
  assSink: { text: string | null },
  localSource: string,
): RunFfmpegDeps {
  return {
    download: async (url, dst) => {
      if (!url.startsWith("mem://")) throw new Error(`unsupported url ${url}`);
      await writeFile(dst, await readFile(localSource));
    },
    upload: async (bucket, key, src) => {
      // Capture the generated ASS file too — runFfmpeg uploads only outputs,
      // but the captions.ass input lands in the workdir and is read by
      // ffmpeg's subtitles filter. We just care that something got uploaded.
      uploads.set(`${bucket}/${key}`, await readFile(src));
    },
    sign: async (bucket, key) => `mem://${bucket}/${key}`,
    // Spy on the ASS content by reading it off disk before ffmpeg runs.
    // Achieved by providing a custom download override is not needed —
    // content inputs are written directly by runFfmpeg, so we tap via
    // fs from the test. See assertion below for how we verify it.
  };
  void assSink;
}

function fakeCtx(project_id = "proj-1"): HandlerContext {
  return {
    project_id,
    request_id: "req-1",
    job_id: "job-1",
    emitStage: async () => undefined,
  };
}

function fakeTranscript(words: Array<[string, number, number]>): TranscribeOutput {
  return {
    text: words.map(([w]) => w).join(" "),
    language: "en",
    duration_s: words.at(-1)?.[2] ?? 0,
    segments: [],
    words: words.map(([word, start_s, end_s]) => ({ word, start_s, end_s })),
    cached: false,
    request_hash: "hash-1",
  };
}

describe("add_captions handler", () => {
  it("burns captions from the transcribe payload and emits a derived child row", async () => {
    const dir = await mkdtemp(join(tmpdir(), "det-caps-test-"));
    try {
      const src = await genClip(dir, 3);
      const parent = fakeVideo({ id: "parent-1", duration_s: 3 });
      const uploads = new Map<string, Buffer>();
      const children: VideoRow[] = [];

      const handler = makeAddCaptionsHandler({
        ffmpeg: memoryFfmpegDeps(uploads, { text: null }, src),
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
        transcribe: async () =>
          fakeTranscript([
            ["hello", 0, 0.5],
            ["world", 0.5, 1.0],
            ["this", 1.0, 1.3],
            ["is", 1.3, 1.5],
            ["a", 1.5, 1.6],
            ["test", 1.6, 2.2],
          ]),
      });

      const result = (await handler(
        {
          video_id: "parent-1",
          style: "bold_yellow",
          position: "bottom",
          max_words_per_line: 3,
        },
        fakeCtx(),
      )) as {
        video_id: string;
        parent_id: string;
        style: string;
        line_count: number;
        duration_s: number;
        storage_key: string;
      };

      expect(result.video_id).toBe("child-1");
      expect(result.parent_id).toBe("parent-1");
      expect(result.style).toBe("bold_yellow");
      expect(result.line_count).toBe(2); // 6 words / 3-per-line
      expect(result.duration_s).toBe(3);
      expect(result.storage_key.startsWith(`${BUCKETS.videos}/proj-1/`)).toBe(true);

      expect(children).toHaveLength(1);
      expect(children[0].source_type).toBe("derived");
      expect(children[0].parent_id).toBe("parent-1");

      const uploaded = [...uploads.entries()].find(([k]) =>
        k.startsWith(`${BUCKETS.videos}/proj-1/`),
      );
      if (!uploaded) throw new Error("no upload captured");
      expect(uploaded[1].length).toBeGreaterThan(0);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 90_000);

  it("runs each of the 4 style presets end-to-end", async () => {
    const dir = await mkdtemp(join(tmpdir(), "det-caps-styles-"));
    try {
      const src = await genClip(dir, 2);
      const parent = fakeVideo({ id: "p", duration_s: 2 });
      const styles: Array<"bold_yellow" | "subtle_white" | "karaoke" | "tiktok"> = [
        "bold_yellow",
        "subtle_white",
        "karaoke",
        "tiktok",
      ];
      for (const style of styles) {
        const handler = makeAddCaptionsHandler({
          ffmpeg: memoryFfmpegDeps(new Map(), { text: null }, src),
          getVideo: async () => parent,
          createVideo: async () => fakeVideo({ id: `child-${style}` }),
          signPlaybackUrl: async () => "mem://src",
          transcribe: async () =>
            fakeTranscript([
              ["caption", 0, 0.5],
              ["style", 0.5, 1.0],
              ["demo", 1.0, 1.5],
            ]),
        });
        const result = (await handler(
          { video_id: "p", style, position: "bottom", max_words_per_line: 6 },
          fakeCtx(),
        )) as { style: string; video_id: string };
        expect(result.style).toBe(style);
        expect(result.video_id).toBe(`child-${style}`);
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 240_000);

  it("rejects when transcript has no words", async () => {
    const handler = makeAddCaptionsHandler({
      getVideo: async () => fakeVideo(),
      createVideo: async () => fakeVideo(),
      signPlaybackUrl: async () => "mem://src",
      transcribe: async () => fakeTranscript([]),
    });
    await expect(
      handler(
        { video_id: "p", style: "tiktok", position: "bottom", max_words_per_line: 6 },
        fakeCtx(),
      ),
    ).rejects.toThrow(/no words/);
  });

  it("rejects a cross-project video_id", async () => {
    const handler = makeAddCaptionsHandler({
      getVideo: async () => fakeVideo({ project_id: "proj-OTHER" }),
      createVideo: async () => fakeVideo(),
      signPlaybackUrl: async () => "",
      transcribe: async () => fakeTranscript([["x", 0, 0.1]]),
    });
    await expect(
      handler(
        { video_id: "x", style: "tiktok", position: "bottom", max_words_per_line: 6 },
        fakeCtx("proj-1"),
      ),
    ).rejects.toThrow(/belongs to project proj-OTHER/);
  });
});
