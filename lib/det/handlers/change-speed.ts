// DET-3: change_speed tool handler.
//
// Video: `setpts=PTS/{speed}` — retimes frames for faster / slower playback.
// Audio: `atempo={speed}` — preserves pitch. ffmpeg's atempo filter accepts
// factors in [0.5, 2.0]; we chain multiple filters to cover the schema range
// [0.25, 4.0]. `preserve_pitch=false` is accepted for schema compatibility
// but maps to the same atempo chain — ffmpeg-static 6.0 does not bundle
// librubberband, so a proper pitch-shifting path would need a custom build.
// Document the limitation rather than silently drop audio.

import "server-only";
import { randomUUID } from "node:crypto";
import type { z } from "zod";

import { changeSpeedInput } from "@/lib/tools/schemas";
import { BUCKETS } from "@/lib/clients/supabase";
import { signStorageKey } from "@/lib/storage";
import {
  runFfmpeg,
  type FfmpegResultOutput,
  type RunFfmpegDeps,
} from "@/lib/det/ffmpeg";
import type { HandlerContext, HandlerFn } from "@/lib/tools/dispatch";
import { createVideo, getVideo, type VideoRow } from "@/lib/repo/videos";

import { stageForwarder } from "./emit";

export type ChangeSpeedInput = z.infer<typeof changeSpeedInput>;

export type ChangeSpeedResult = {
  video_id: string;
  video_url: string;
  parent_id: string;
  duration_s: number | null;
  storage_key: string;
  speed: number;
};

export type ChangeSpeedDeps = {
  ffmpeg?: RunFfmpegDeps;
  getVideo?: (id: string) => Promise<VideoRow | null>;
  createVideo?: typeof createVideo;
  signPlaybackUrl?: (storageKey: string) => Promise<string>;
};

const MIN_SPEED = 0.25;
const MAX_SPEED = 4.0;

export function makeChangeSpeedHandler(deps: ChangeSpeedDeps = {}): HandlerFn {
  const readVideo = deps.getVideo ?? ((id) => getVideo(id));
  const writeVideo = deps.createVideo ?? createVideo;
  const sign = deps.signPlaybackUrl ?? ((key) => signStorageKey(key));

  return async function changeSpeedRun(rawArgs: unknown, ctx: HandlerContext) {
    const params = changeSpeedInput.parse(rawArgs);
    // Schema already constrains speed ∈ [0.25, 4.0]; clamp as defense in
    // depth if the schema is relaxed later.
    const speed = clamp(params.speed, MIN_SPEED, MAX_SPEED);
    if (speed <= 0) throw new Error(`change_speed: invalid speed ${speed}`);

    const parent = await readVideo(params.video_id);
    if (!parent) throw new Error(`change_speed: video ${params.video_id} not found`);
    if (!parent.storage_key) {
      throw new Error(`change_speed: video ${parent.id} has no storage_key`);
    }
    if (parent.project_id !== ctx.project_id) {
      throw new Error(
        `change_speed: video ${parent.id} belongs to project ${parent.project_id}, not ctx.project_id=${ctx.project_id}`,
      );
    }

    const parentUrl = await sign(parent.storage_key);
    const childId = randomUUID();
    const outPath = `${parent.project_id}/${childId}.mp4`;
    const storageKey = `${BUCKETS.videos}/${outPath}`;

    const vFilter = `setpts=PTS/${speed}`;
    const aFilter = atempoChain(speed);

    const result = await runFfmpeg(
      [
        "-y",
        "-i",
        "in.mp4",
        "-filter:v",
        vFilter,
        "-filter:a",
        aFilter,
        "-movflags",
        "+faststart",
        "out.mp4",
      ],
      [{ url: parentUrl, name: "in.mp4" }],
      [{ name: "out.mp4", bucket: BUCKETS.videos, storage_key: outPath }],
      {
        emit: stageForwarder(ctx),
        job_id: ctx.job_id,
        tool_name: "change_speed",
        deps: deps.ffmpeg,
        signal: ctx.signal,
      },
    );

    const out = firstOutput(result.outputs);
    const nextDuration =
      typeof parent.duration_s === "number" && Number.isFinite(parent.duration_s)
        ? round3(parent.duration_s / speed)
        : null;

    const child = await writeVideo({
      project_id: parent.project_id,
      source_type: "derived",
      parent_id: parent.id,
      storage_key: storageKey,
      video_url: out.signed_url,
      duration_s: nextDuration,
      aspect_ratio: parent.aspect_ratio,
    });

    return {
      video_id: child.id,
      video_url: out.signed_url,
      parent_id: parent.id,
      duration_s: nextDuration,
      storage_key: storageKey,
      speed,
    } satisfies ChangeSpeedResult;
  };
}

export const changeSpeedHandler = makeChangeSpeedHandler();

// Build a chained atempo filter string that covers speed ∈ [0.25, 4.0].
// Each instance clamps to [0.5, 2.0] — the ffmpeg atempo range. We cascade
// as many filters as needed. Exposed for unit tests.
export function atempoChain(speed: number): string {
  if (!(speed > 0)) throw new Error(`atempoChain: invalid speed ${speed}`);
  const parts: number[] = [];
  let remaining = speed;
  // Guard loop count — max 4 chain elements covers the full [0.25, 4.0].
  for (let i = 0; i < 8 && remaining > 2.0; i++) {
    parts.push(2.0);
    remaining /= 2.0;
  }
  for (let i = 0; i < 8 && remaining < 0.5; i++) {
    parts.push(0.5);
    remaining *= 2.0;
  }
  parts.push(remaining);
  return parts.map((s) => `atempo=${formatFactor(s)}`).join(",");
}

function formatFactor(n: number): string {
  // Trim trailing zeros so "2.0000" → "2"; keeps filter strings readable.
  return Number.parseFloat(n.toFixed(4)).toString();
}

function firstOutput(outputs: FfmpegResultOutput[]): FfmpegResultOutput {
  const out = outputs[0];
  if (!out) throw new Error("change_speed: ffmpeg produced no output");
  return out;
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.min(Math.max(n, lo), hi);
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}
