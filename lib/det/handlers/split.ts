// DET-5: split tool handler.
//
// Splits one parent video into N+1 segments at the supplied timestamps.
// Pure `-c copy` — no re-encode — so cost and latency scale with download
// size rather than playback time. ffmpeg's multi-output pattern lets a
// single decode feed every segment:
//
//   ffmpeg -y -i in.mp4 \
//     -ss 0 -t P1 -c copy seg0.mp4 \
//     -ss P1 -t (P2-P1) -c copy seg1.mp4 \
//     ... \
//     -ss PN -c copy segN.mp4

import "server-only";
import { randomUUID } from "node:crypto";
import type { z } from "zod";

import { splitInput } from "@/lib/tools/schemas";
import { BUCKETS } from "@/lib/clients/supabase";
import { signStorageKey } from "@/lib/storage";
import {
  runFfmpeg,
  type FfmpegOutput,
  type FfmpegResultOutput,
  type RunFfmpegDeps,
} from "@/lib/det/ffmpeg";
import type { HandlerContext, HandlerFn } from "@/lib/tools/dispatch";
import { createVideo, getVideo, type VideoRow } from "@/lib/repo/videos";

import { stageForwarder } from "./emit";

export type SplitInput = z.infer<typeof splitInput>;

export type SplitSegment = {
  video_id: string;
  video_url: string;
  storage_key: string;
  start_s: number;
  duration_s: number | null;
};

export type SplitResult = {
  /** Convenience: first segment's video_id — lets dispatcher stamp output_video_id. */
  video_id: string;
  /** Convenience: first segment's signed URL — lets dispatcher stamp output_url. */
  video_url: string;
  parent_id: string;
  video_ids: string[];
  segments: SplitSegment[];
};

export type SplitDeps = {
  ffmpeg?: RunFfmpegDeps;
  getVideo?: (id: string) => Promise<VideoRow | null>;
  createVideo?: typeof createVideo;
  signPlaybackUrl?: (storageKey: string) => Promise<string>;
};

export function makeSplitHandler(deps: SplitDeps = {}): HandlerFn {
  const readVideo = deps.getVideo ?? ((id) => getVideo(id));
  const writeVideo = deps.createVideo ?? createVideo;
  const sign = deps.signPlaybackUrl ?? ((key) => signStorageKey(key));

  return async function splitRun(rawArgs: unknown, ctx: HandlerContext) {
    const params = splitInput.parse(rawArgs);

    const parent = await readVideo(params.video_id);
    if (!parent) throw new Error(`split: video ${params.video_id} not found`);
    if (!parent.storage_key) {
      throw new Error(`split: video ${parent.id} has no storage_key`);
    }
    if (parent.project_id !== ctx.project_id) {
      throw new Error(
        `split: video ${parent.id} belongs to project ${parent.project_id}, not ctx.project_id=${ctx.project_id}`,
      );
    }

    const parentDuration = toNumber(parent.duration_s);
    const points = normalizePoints(params.split_points_s, parentDuration);
    const segments = buildSegments(points, parentDuration);

    const parentUrl = await sign(parent.storage_key);

    const outputs: (FfmpegOutput & { name: string })[] = segments.map((_, i) => ({
      name: `seg${i}.mp4`,
      bucket: BUCKETS.videos,
      storage_key: `${parent.project_id}/${randomUUID()}.mp4`,
    }));

    const ffmpegArgs = ["-y", "-i", "in.mp4"];
    segments.forEach((seg, i) => {
      // Output-scoped options. Order matters: each output's options precede
      // the output filename.
      ffmpegArgs.push("-ss", seg.start_s.toString());
      if (seg.duration_s !== null) {
        ffmpegArgs.push("-t", seg.duration_s.toString());
      }
      ffmpegArgs.push("-c", "copy", "-avoid_negative_ts", "make_zero", outputs[i].name);
    });

    const result = await runFfmpeg(
      ffmpegArgs,
      [{ url: parentUrl, name: "in.mp4" }],
      outputs,
      {
        emit: stageForwarder(ctx),
        job_id: ctx.job_id,
        tool_name: "split",
        deps: deps.ffmpeg,
        signal: ctx.signal,
      },
    );

    if (result.outputs.length !== segments.length) {
      throw new Error(
        `split: expected ${segments.length} outputs, ffmpeg produced ${result.outputs.length}`,
      );
    }

    const created: SplitSegment[] = [];
    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i];
      const out = resultOut(result.outputs, outputs[i].name);
      const child = await writeVideo({
        project_id: parent.project_id,
        source_type: "derived",
        parent_id: parent.id,
        storage_key: `${BUCKETS.videos}/${outputs[i].storage_key}`,
        video_url: out.signed_url,
        duration_s: seg.duration_s,
        aspect_ratio: parent.aspect_ratio,
      });
      created.push({
        video_id: child.id,
        video_url: out.signed_url,
        storage_key: `${BUCKETS.videos}/${outputs[i].storage_key}`,
        start_s: seg.start_s,
        duration_s: seg.duration_s,
      });
    }

    return {
      video_id: created[0].video_id,
      video_url: created[0].video_url,
      parent_id: parent.id,
      video_ids: created.map((s) => s.video_id),
      segments: created,
    } satisfies SplitResult;
  };
}

export const splitHandler = makeSplitHandler();

// --- helpers ----------------------------------------------------------------

type Segment = { start_s: number; duration_s: number | null };

/** Sort + dedupe split points, validate against parent duration when known. */
export function normalizePoints(
  raw: number[],
  parentDuration: number | null,
): number[] {
  const filtered = Array.from(new Set(raw.filter((p) => Number.isFinite(p) && p > 0)));
  filtered.sort((a, b) => a - b);
  if (filtered.length === 0) {
    throw new Error("split: no valid split points (>0) supplied");
  }
  if (parentDuration !== null) {
    for (const p of filtered) {
      if (p >= parentDuration) {
        throw new Error(
          `split: split point ${p}s is at/after parent duration ${parentDuration}s`,
        );
      }
    }
  }
  return filtered;
}

/**
 * Build N+1 contiguous segments from N split points. If parentDuration is
 * known, the last segment carries its precise duration; otherwise the last
 * segment's duration_s is null and ffmpeg reads to EOF.
 */
export function buildSegments(
  points: number[],
  parentDuration: number | null,
): Segment[] {
  const segments: Segment[] = [];
  let start = 0;
  for (const p of points) {
    segments.push({ start_s: round3(start), duration_s: round3(p - start) });
    start = p;
  }
  segments.push({
    start_s: round3(start),
    duration_s:
      parentDuration === null ? null : round3(Math.max(0, parentDuration - start)),
  });
  return segments;
}

function resultOut(outputs: FfmpegResultOutput[], name: string): FfmpegResultOutput {
  const out = outputs.find((o) => o.name === name);
  if (!out) throw new Error(`split: ffmpeg did not produce ${name}`);
  return out;
}

function toNumber(n: unknown): number | null {
  if (n === null || n === undefined) return null;
  const v = typeof n === "number" ? n : Number(n);
  return Number.isFinite(v) ? v : null;
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}
