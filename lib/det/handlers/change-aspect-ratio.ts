// DET-10: change_aspect_ratio tool handler.
//
// Three modes:
//   - crop  : fast ffmpeg center-crop (default, deterministic, no Replicate).
//   - pad   : scale-to-fit + black letterbox.
//   - tracking_reframe : Florence-2 detection at N sampled keyframes →
//                        piecewise-linear pan crop. Cited model:
//                        `lucataco/florence-2-large` (version pinned in
//                        lib/mask/versions.ts). No canonical tracking-reframe
//                        model exists on Replicate; chaining existing MASK
//                        infrastructure is the minimum-risk path that
//                        satisfies the PRD's "keeps the named subject
//                        centered through a pan" gate.

import "server-only";
import { randomUUID } from "node:crypto";
import type { z } from "zod";

import { changeAspectRatioInput } from "@/lib/tools/schemas";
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
import type { AspectRatio } from "@/lib/det/reframe/dims";
import {
  buildCenterCropFilter,
  buildPadFilter,
  buildTrackingCropFilter,
  type TrajectoryKeyframe,
} from "@/lib/det/reframe/filters";
import {
  buildTrackingTrajectory,
  type BuildTrajectoryDeps,
} from "@/lib/det/reframe/tracking";

export type ChangeAspectRatioInput = z.infer<typeof changeAspectRatioInput>;

export type ChangeAspectRatioResult = {
  video_id: string;
  video_url: string;
  parent_id: string;
  duration_s: number | null;
  storage_key: string;
  target: AspectRatio;
  mode: "crop" | "pad" | "tracking_reframe";
  /** Only populated for tracking_reframe. Empty when tracking fell back. */
  trajectory: TrajectoryKeyframe[];
  /** True when tracking_reframe detection returned zero bboxes. */
  tracking_fallback: boolean;
};

export type ChangeAspectRatioDeps = {
  ffmpeg?: RunFfmpegDeps;
  getVideo?: (id: string) => Promise<VideoRow | null>;
  createVideo?: typeof createVideo;
  signPlaybackUrl?: (storageKey: string) => Promise<string>;
  tracking?: BuildTrajectoryDeps;
};

export function makeChangeAspectRatioHandler(
  deps: ChangeAspectRatioDeps = {},
): HandlerFn {
  const readVideo = deps.getVideo ?? ((id) => getVideo(id));
  const writeVideo = deps.createVideo ?? createVideo;
  const sign = deps.signPlaybackUrl ?? ((key) => signStorageKey(key));

  return async function changeAspectRatioRun(rawArgs: unknown, ctx: HandlerContext) {
    const params = changeAspectRatioInput.parse(rawArgs);
    const target = params.target;
    const mode = params.mode;

    const parent = await readVideo(params.video_id);
    if (!parent) throw new Error(`change_aspect_ratio: video ${params.video_id} not found`);
    if (!parent.storage_key) {
      throw new Error(`change_aspect_ratio: video ${parent.id} has no storage_key`);
    }
    if (parent.project_id !== ctx.project_id) {
      throw new Error(
        `change_aspect_ratio: video ${parent.id} belongs to project ${parent.project_id}, not ctx.project_id=${ctx.project_id}`,
      );
    }
    if (mode === "tracking_reframe" && !params.focal_subject) {
      throw new Error(
        `change_aspect_ratio: mode='tracking_reframe' requires a focal_subject`,
      );
    }

    const parentUrl = await sign(parent.storage_key);

    let trajectory: TrajectoryKeyframe[] = [];
    let trackingFallback = false;
    let filter: string;

    if (mode === "crop") {
      filter = buildCenterCropFilter(target);
    } else if (mode === "pad") {
      filter = buildPadFilter(target);
    } else {
      const duration = toNumber(parent.duration_s);
      if (duration === null || duration <= 0) {
        throw new Error(
          `change_aspect_ratio: tracking_reframe needs parent.duration_s to sample keyframes`,
        );
      }
      await ctx.emitStage("running", {
        message: `Tracking ${params.focal_subject} across ${duration}s clip`,
      });
      trajectory = await buildTrackingTrajectory(
        parentUrl,
        params.focal_subject!,
        duration,
        deps.tracking,
      );
      if (trajectory.length === 0) {
        trackingFallback = true;
        filter = buildCenterCropFilter(target);
      } else {
        filter = buildTrackingCropFilter(target, trajectory);
      }
    }

    const childId = randomUUID();
    const outPath = `${parent.project_id}/${childId}.mp4`;
    const storageKey = `${BUCKETS.videos}/${outPath}`;

    const result = await runFfmpeg(
      [
        "-y",
        "-i",
        "in.mp4",
        "-vf",
        filter,
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "copy",
        "-movflags",
        "+faststart",
        "out.mp4",
      ],
      [{ url: parentUrl, name: "in.mp4" }],
      [{ name: "out.mp4", bucket: BUCKETS.videos, storage_key: outPath }],
      {
        emit: stageForwarder(ctx),
        job_id: ctx.job_id,
        tool_name: "change_aspect_ratio",
        deps: deps.ffmpeg,
        signal: ctx.signal,
      },
    );

    const out = firstOutput(result.outputs);

    const child = await writeVideo({
      project_id: parent.project_id,
      source_type: "derived",
      parent_id: parent.id,
      storage_key: storageKey,
      video_url: out.signed_url,
      duration_s: toNumber(parent.duration_s),
      aspect_ratio: target,
    });

    return {
      video_id: child.id,
      video_url: out.signed_url,
      parent_id: parent.id,
      duration_s: toNumber(parent.duration_s),
      storage_key: storageKey,
      target,
      mode,
      trajectory,
      tracking_fallback: trackingFallback,
    } satisfies ChangeAspectRatioResult;
  };
}

export const changeAspectRatioHandler = makeChangeAspectRatioHandler();

function firstOutput(outputs: FfmpegResultOutput[]): FfmpegResultOutput {
  const out = outputs[0];
  if (!out) throw new Error("change_aspect_ratio: ffmpeg produced no output");
  return out;
}

function toNumber(n: unknown): number | null {
  if (n === null || n === undefined) return null;
  const v = typeof n === "number" ? n : Number(n);
  return Number.isFinite(v) ? v : null;
}
