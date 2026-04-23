// DET-2: trim tool handler.
//
// Fits the dispatcher's HandlerFn shape (lib/tools/dispatch.ts): takes the
// validated zod input + HandlerContext from ORC-3/4, emits at least one
// stage event via ctx.emitStage, and returns the standard deterministic
// output contract { video_id, video_url }.

import "server-only";
import { randomUUID } from "node:crypto";
import type { z } from "zod";

import { trimInput } from "@/lib/tools/schemas";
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

export type TrimInput = z.infer<typeof trimInput>;

export type TrimResult = {
  video_id: string;
  video_url: string;
  parent_id: string;
  duration_s: number;
  storage_key: string;
};

export type TrimDeps = {
  /** Injection hook for tests / alternate storage backends. */
  ffmpeg?: RunFfmpegDeps;
  /** Swap the DB reader. Defaults to lib/repo/videos.getVideo. */
  getVideo?: (id: string) => Promise<VideoRow | null>;
  /** Swap the DB writer. Defaults to lib/repo/videos.createVideo. */
  createVideo?: typeof createVideo;
  /** Override playback signer. Defaults to lib/storage.signStorageKey. */
  signPlaybackUrl?: (storageKey: string) => Promise<string>;
};

export function makeTrimHandler(deps: TrimDeps = {}): HandlerFn {
  const readVideo = deps.getVideo ?? ((id) => getVideo(id));
  const writeVideo = deps.createVideo ?? createVideo;
  const sign = deps.signPlaybackUrl ?? ((key) => signStorageKey(key));

  return async function trimRun(rawArgs: unknown, ctx: HandlerContext) {
    const params = trimInput.parse(rawArgs);
    if (params.end_s <= params.start_s) {
      throw new Error(
        `trim: end_s (${params.end_s}) must be greater than start_s (${params.start_s})`,
      );
    }
    const duration = params.end_s - params.start_s;

    const parent = await readVideo(params.video_id);
    if (!parent) throw new Error(`trim: video ${params.video_id} not found`);
    if (!parent.storage_key) {
      throw new Error(`trim: video ${parent.id} has no storage_key`);
    }
    if (parent.project_id !== ctx.project_id) {
      throw new Error(
        `trim: video ${parent.id} belongs to project ${parent.project_id}, not ctx.project_id=${ctx.project_id}`,
      );
    }

    const parentUrl = await sign(parent.storage_key);
    const childId = randomUUID();
    const outPath = `${parent.project_id}/${childId}.mp4`;
    const storageKey = `${BUCKETS.videos}/${outPath}`;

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
      [{ name: "out.mp4", bucket: BUCKETS.videos, storage_key: outPath }],
      {
        emit: stageForwarder(ctx),
        job_id: ctx.job_id,
        tool_name: "trim",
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
      duration_s: duration,
      aspect_ratio: parent.aspect_ratio,
    });

    return {
      video_id: child.id,
      video_url: out.signed_url,
      parent_id: parent.id,
      duration_s: duration,
      storage_key: storageKey,
    } satisfies TrimResult;
  };
}

export const trimHandler = makeTrimHandler();

function firstOutput(outputs: FfmpegResultOutput[]): FfmpegResultOutput {
  const out = outputs[0];
  if (!out) throw new Error("trim: ffmpeg produced no output");
  return out;
}
