// DET-4: concat tool handler.
//
// Concatenates multiple videos in order. Unlike the PRD's original concat
// demuxer path (which required identical aspect + codec), we normalize every
// input to a common canonical resolution inferred from the first clip's
// aspect_ratio and re-encode with libx264. The cost is an extra encode step;
// the payoff is that users aren't blocked by codec mismatches (most common
// when mixing uploads, generated clips, and DET-derived clips).
//
// ffmpeg filter graph:
//   [i:v]scale=W:H:force_original_aspect_ratio=decrease,
//                 pad=W:H:...:setsar=1,fps=30,format=yuv420p[vi]
//   [i:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo[ai]
//   [v0][a0]...[vN-1][aN-1]concat=n=N:v=1:a=1[v][a]
// then `-map "[v]" -map "[a]"`.

import "server-only";
import { randomUUID } from "node:crypto";
import type { z } from "zod";

import { concatInput } from "@/lib/tools/schemas";
import { BUCKETS } from "@/lib/clients/supabase";
import { signStorageKey } from "@/lib/storage";
import {
  runFfmpeg,
  type FfmpegInput,
  type FfmpegResultOutput,
  type RunFfmpegDeps,
} from "@/lib/det/ffmpeg";
import type { HandlerContext, HandlerFn } from "@/lib/tools/dispatch";
import { createVideo, getVideo, type VideoRow } from "@/lib/repo/videos";

import { stageForwarder } from "./emit";

export type ConcatInput = z.infer<typeof concatInput>;

export type ConcatResult = {
  video_id: string;
  video_url: string;
  parent_id: string;
  duration_s: number | null;
  aspect_ratio: string;
  storage_key: string;
  clip_count: number;
};

export type ConcatDeps = {
  ffmpeg?: RunFfmpegDeps;
  getVideo?: (id: string) => Promise<VideoRow | null>;
  createVideo?: typeof createVideo;
  signPlaybackUrl?: (storageKey: string) => Promise<string>;
};

// Canonical dimensions per aspect_ratio. ffmpeg scales + letterboxes inputs
// to these so mismatched sources line up cleanly at concat time.
const ASPECT_DIMS: Record<string, { w: number; h: number }> = {
  "16:9": { w: 1920, h: 1080 },
  "9:16": { w: 1080, h: 1920 },
  "1:1": { w: 1080, h: 1080 },
  "4:5": { w: 1080, h: 1350 },
};
const DEFAULT_ASPECT = "16:9";

export function makeConcatHandler(deps: ConcatDeps = {}): HandlerFn {
  const readVideo = deps.getVideo ?? ((id) => getVideo(id));
  const writeVideo = deps.createVideo ?? createVideo;
  const sign = deps.signPlaybackUrl ?? ((key) => signStorageKey(key));

  return async function concatRun(rawArgs: unknown, ctx: HandlerContext) {
    const params = concatInput.parse(rawArgs);

    // Load + validate every input in order.
    const videos: VideoRow[] = [];
    for (const id of params.video_ids) {
      const row = await readVideo(id);
      if (!row) throw new Error(`concat: video ${id} not found`);
      if (!row.storage_key) throw new Error(`concat: video ${row.id} has no storage_key`);
      if (row.project_id !== ctx.project_id) {
        throw new Error(
          `concat: video ${row.id} belongs to project ${row.project_id}, not ctx.project_id=${ctx.project_id}`,
        );
      }
      videos.push(row);
    }

    const targetAspect = videos[0].aspect_ratio ?? DEFAULT_ASPECT;
    const dims = ASPECT_DIMS[targetAspect] ?? ASPECT_DIMS[DEFAULT_ASPECT];

    // Parallel sign — storage-side calls are independent. Preserves input order.
    const signed = await Promise.all(videos.map((v) => sign(v.storage_key!)));
    const inputs: FfmpegInput[] = signed.map((url, i) => ({ url, name: `in${i}.mp4` }));

    const childId = randomUUID();
    const outPath = `${ctx.project_id}/${childId}.mp4`;
    const storageKey = `${BUCKETS.videos}/${outPath}`;

    const filterComplex = buildFilterComplex(videos.length, dims.w, dims.h);
    const ffmpegArgs = [
      "-y",
      ...inputs.flatMap((inp) => ["-i", inp.name]),
      "-filter_complex",
      filterComplex,
      "-map",
      "[v]",
      "-map",
      "[a]",
      "-c:v",
      "libx264",
      "-preset",
      "veryfast",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      "-b:a",
      "192k",
      "-movflags",
      "+faststart",
      "out.mp4",
    ];

    const result = await runFfmpeg(
      ffmpegArgs,
      inputs,
      [{ name: "out.mp4", bucket: BUCKETS.videos, storage_key: outPath }],
      {
        emit: stageForwarder(ctx),
        job_id: ctx.job_id,
        tool_name: "concat",
        deps: deps.ffmpeg,
        signal: ctx.signal,
      },
    );

    const out = firstOutput(result.outputs);
    const totalDuration = sumDurations(videos);

    const child = await writeVideo({
      project_id: ctx.project_id,
      source_type: "derived",
      parent_id: videos[0].id,
      storage_key: storageKey,
      video_url: out.signed_url,
      duration_s: totalDuration,
      aspect_ratio: targetAspect,
    });

    return {
      video_id: child.id,
      video_url: out.signed_url,
      parent_id: videos[0].id,
      duration_s: totalDuration,
      aspect_ratio: targetAspect,
      storage_key: storageKey,
      clip_count: videos.length,
    } satisfies ConcatResult;
  };
}

export const concatHandler = makeConcatHandler();

/**
 * Build the `-filter_complex` graph for an N-way v=1,a=1 concat. Every input
 * is scaled-with-letterbox to (w,h), pinned to 30 fps + yuv420p, and its
 * audio is resampled to 48 kHz stereo fltp. Exposed for unit tests.
 */
export function buildFilterComplex(n: number, w: number, h: number): string {
  if (n < 2) throw new Error(`buildFilterComplex: n must be >= 2 (got ${n})`);
  const segments: string[] = [];
  for (let i = 0; i < n; i++) {
    segments.push(
      `[${i}:v]scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=30,format=yuv420p[v${i}]`,
    );
    segments.push(
      `[${i}:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo[a${i}]`,
    );
  }
  const concatInputs = Array.from({ length: n }, (_, i) => `[v${i}][a${i}]`).join("");
  segments.push(`${concatInputs}concat=n=${n}:v=1:a=1[v][a]`);
  return segments.join(";");
}

function firstOutput(outputs: FfmpegResultOutput[]): FfmpegResultOutput {
  const out = outputs[0];
  if (!out) throw new Error("concat: ffmpeg produced no output");
  return out;
}

function sumDurations(videos: VideoRow[]): number | null {
  let total = 0;
  for (const v of videos) {
    if (v.duration_s === null || v.duration_s === undefined) return null;
    const n = typeof v.duration_s === "number" ? v.duration_s : Number(v.duration_s);
    if (!Number.isFinite(n)) return null;
    total += n;
  }
  return Math.round(total * 1000) / 1000;
}
