// DET-7: add_text_overlay tool handler.
//
// Burns a single text overlay into the parent clip using ffmpeg's drawtext
// filter. The caller picks a style preset (hook / cta / lower_third /
// minimal) and an animation preset (fade / slide_up / pop); the overlay
// builder in ./text-overlay/drawtext.ts assembles the filter string,
// including timeline expressions on alpha / x / y.
//
// Text is passed via a drawtext `textfile=` reference so we avoid every
// shell-escaping gotcha around quotes, commas, and colons inside the text
// itself. The file is written to runFfmpeg's workdir via FfmpegInput.content.

import "server-only";
import { randomUUID } from "node:crypto";
import type { z } from "zod";

import { addTextOverlayInput } from "@/lib/tools/schemas";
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
import { TEXT_OVERLAY_STYLES, type TextOverlayStyleName } from "./text-overlay/styles";
import { buildDrawText, type Animation, type Position } from "./text-overlay/drawtext";

export type AddTextOverlayInput = z.infer<typeof addTextOverlayInput>;

export type AddTextOverlayResult = {
  video_id: string;
  video_url: string;
  parent_id: string;
  duration_s: number | null;
  storage_key: string;
  style: TextOverlayStyleName;
  animation: Animation;
  window_s: [number, number];
};

export type AddTextOverlayDeps = {
  ffmpeg?: RunFfmpegDeps;
  getVideo?: (id: string) => Promise<VideoRow | null>;
  createVideo?: typeof createVideo;
  signPlaybackUrl?: (storageKey: string) => Promise<string>;
};

export function makeAddTextOverlayHandler(deps: AddTextOverlayDeps = {}): HandlerFn {
  const readVideo = deps.getVideo ?? ((id) => getVideo(id));
  const writeVideo = deps.createVideo ?? createVideo;
  const sign = deps.signPlaybackUrl ?? ((key) => signStorageKey(key));

  return async function addTextOverlayRun(rawArgs: unknown, ctx: HandlerContext) {
    const params = addTextOverlayInput.parse(rawArgs);
    if (params.end_s <= params.start_s) {
      throw new Error(
        `add_text_overlay: end_s (${params.end_s}) must be greater than start_s (${params.start_s})`,
      );
    }
    const style = TEXT_OVERLAY_STYLES[params.style];

    const parent = await readVideo(params.video_id);
    if (!parent) throw new Error(`add_text_overlay: video ${params.video_id} not found`);
    if (!parent.storage_key) {
      throw new Error(`add_text_overlay: video ${parent.id} has no storage_key`);
    }
    if (parent.project_id !== ctx.project_id) {
      throw new Error(
        `add_text_overlay: video ${parent.id} belongs to project ${parent.project_id}, not ctx.project_id=${ctx.project_id}`,
      );
    }

    const parentUrl = await sign(parent.storage_key);
    const childId = randomUUID();
    const outPath = `${parent.project_id}/${childId}.mp4`;
    const storageKey = `${BUCKETS.videos}/${outPath}`;

    const position: Position =
      typeof params.position === "string"
        ? params.position
        : { x: params.position.x, y: params.position.y };

    const filter = buildDrawText({
      textfile: "overlay.txt",
      style,
      position,
      start_s: params.start_s,
      end_s: params.end_s,
      animation: params.animation,
    });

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
      [
        { url: parentUrl, name: "in.mp4" },
        { name: "overlay.txt", content: params.text },
      ],
      [{ name: "out.mp4", bucket: BUCKETS.videos, storage_key: outPath }],
      {
        emit: stageForwarder(ctx),
        job_id: ctx.job_id,
        tool_name: "add_text_overlay",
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
      aspect_ratio: parent.aspect_ratio,
    });

    return {
      video_id: child.id,
      video_url: out.signed_url,
      parent_id: parent.id,
      duration_s: toNumber(parent.duration_s),
      storage_key: storageKey,
      style: params.style,
      animation: params.animation,
      window_s: [params.start_s, params.end_s],
    } satisfies AddTextOverlayResult;
  };
}

export const addTextOverlayHandler = makeAddTextOverlayHandler();

function firstOutput(outputs: FfmpegResultOutput[]): FfmpegResultOutput {
  const out = outputs[0];
  if (!out) throw new Error("add_text_overlay: ffmpeg produced no output");
  return out;
}

function toNumber(n: unknown): number | null {
  if (n === null || n === undefined) return null;
  const v = typeof n === "number" ? n : Number(n);
  return Number.isFinite(v) ? v : null;
}
