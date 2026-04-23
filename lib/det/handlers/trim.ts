// DET-2: trim tool handler.
//
// Flow:
//   1. Validate params via trimInput (lib/tools/schemas.ts — frozen zod).
//   2. Load parent video row. storage_key encodes "<bucket>/<path>" per DB-3.
//   3. Sign the parent's playback URL.
//   4. runFfmpeg `-ss START -i in.mp4 -t DURATION -c copy out.mp4`.
//   5. Insert a derived child videos row with parent_id.
//   6. Return { video_id, video_url }.
//
// The handler never touches ffmpeg directly — it goes through runFfmpeg so
// every DET handler shares one download/upload/signed-URL path.

import { randomUUID } from "node:crypto";
import type { z } from "zod";

import { trimInput } from "@/lib/tools/schemas";
import { BUCKETS, type BucketName } from "@/lib/clients/supabase";
import { getSignedUrl } from "@/lib/storage";
import {
  runFfmpeg,
  type FfmpegResultOutput,
  type RunFfmpegDeps,
} from "@/lib/det/ffmpeg";

import type { HandlerContext } from "./types";
import {
  insertChildVideo as defaultInsertChildVideo,
  loadVideo as defaultLoadVideo,
  type InsertChildInput,
  type VideoRow,
} from "./videos";

export type TrimInput = z.infer<typeof trimInput>;

export type TrimResult = {
  video_id: string;
  video_url: string;
  parent_id: string;
  duration_s: number;
};

export type TrimDeps = {
  /** ffmpeg-side overrides (tests can swap download/upload/sign). */
  ffmpeg?: RunFfmpegDeps;
  /** Override the DB load. Defaults to lib/det/handlers/videos.loadVideo. */
  loadVideo?: (id: string) => Promise<VideoRow>;
  /** Override the DB insert. Defaults to lib/det/handlers/videos.insertChildVideo. */
  insertChildVideo?: (input: InsertChildInput) => Promise<VideoRow>;
  /**
   * Storage-side override: sign a bucket+path for playback. Defaults to
   * lib/storage.getSignedUrl so the handler picks up the per-bucket TTL
   * policy from DB-3.
   */
  signPlaybackUrl?: (bucket: BucketName, path: string) => Promise<string>;
};

export async function trimHandler(
  rawParams: unknown,
  ctx: HandlerContext,
  deps: TrimDeps = {},
): Promise<TrimResult> {
  const params = trimInput.parse(rawParams);
  if (params.end_s <= params.start_s) {
    throw new Error(
      `trim: end_s (${params.end_s}) must be greater than start_s (${params.start_s})`,
    );
  }
  const duration = params.end_s - params.start_s;

  const loadVideo = deps.loadVideo ?? ((id) => defaultLoadVideo(id));
  const insertChildVideo =
    deps.insertChildVideo ?? ((input) => defaultInsertChildVideo(input));
  const sign = deps.signPlaybackUrl ?? ((b, p) => getSignedUrl(b, p));

  const parent = await loadVideo(params.video_id);
  const { bucket: parentBucket, path: parentPath } = resolveStorage(parent);
  const parentUrl = await sign(parentBucket, parentPath);

  const childId = randomUUID();
  const outKey = `${parent.project_id}/${childId}.mp4`;

  const result = await runFfmpeg(
    [
      "-y",
      "-ss",
      params.start_s.toString(),
      "-i",
      "in.mp4",
      "-t",
      duration.toString(),
      "-c",
      "copy",
      "-avoid_negative_ts",
      "make_zero",
      "out.mp4",
    ],
    [{ url: parentUrl, name: "in.mp4" }],
    [{ name: "out.mp4", bucket: BUCKETS.videos, storage_key: outKey }],
    {
      emit: ctx.emit,
      job_id: ctx.job_id,
      tool_name: ctx.tool_name,
      deps: deps.ffmpeg,
    },
  );

  const out = firstOutput(result.outputs);
  const child = await insertChildVideo({
    project_id: parent.project_id,
    parent_id: parent.id,
    storage_key: `${BUCKETS.videos}/${outKey}`,
    video_url: out.signed_url,
    duration_s: duration,
    aspect_ratio: parent.aspect_ratio,
  });

  return {
    video_id: child.id,
    video_url: out.signed_url,
    parent_id: parent.id,
    duration_s: duration,
  };
}

/**
 * Parse `videos.storage_key` ("<bucket>/<path>") into typed parts. The
 * storage_key convention is owned by DB-3 (lib/storage.uploadObject returns
 * the same shape).
 */
function resolveStorage(video: VideoRow): { bucket: BucketName; path: string } {
  const key = video.storage_key;
  if (!key) {
    throw new Error(`trim: video ${video.id} has no storage_key`);
  }
  const idx = key.indexOf("/");
  if (idx <= 0) {
    throw new Error(`trim: invalid storage_key "${key}" on video ${video.id}`);
  }
  const bucket = key.slice(0, idx) as BucketName;
  const path = key.slice(idx + 1);
  if (!(bucket in BUCKETS)) {
    throw new Error(`trim: unknown bucket "${bucket}" on video ${video.id}`);
  }
  return { bucket, path };
}

function firstOutput(outputs: FfmpegResultOutput[]): FfmpegResultOutput {
  const out = outputs[0];
  if (!out) throw new Error("trim: ffmpeg produced no output");
  return out;
}
