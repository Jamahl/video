// DET-9: color_grade tool handler.
//
// Applies a 3D-LUT preset to the parent clip via ffmpeg's lut3d filter.
// The .cube file is procedurally generated per-call (see lib/det/luts/
// generate.ts) and handed to ffmpeg through runFfmpeg's FfmpegInput.content
// path — no on-disk LUT assets or seeding step required.

import "server-only";
import { randomUUID } from "node:crypto";
import type { z } from "zod";

import { colorGradeInput } from "@/lib/tools/schemas";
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
import { generateLUT, type LutPreset } from "@/lib/det/luts/generate";

export type ColorGradeInput = z.infer<typeof colorGradeInput>;

export type ColorGradeResult = {
  video_id: string;
  video_url: string;
  parent_id: string;
  duration_s: number | null;
  storage_key: string;
  preset: LutPreset;
};

export type ColorGradeDeps = {
  ffmpeg?: RunFfmpegDeps;
  getVideo?: (id: string) => Promise<VideoRow | null>;
  createVideo?: typeof createVideo;
  signPlaybackUrl?: (storageKey: string) => Promise<string>;
};

export function makeColorGradeHandler(deps: ColorGradeDeps = {}): HandlerFn {
  const readVideo = deps.getVideo ?? ((id) => getVideo(id));
  const writeVideo = deps.createVideo ?? createVideo;
  const sign = deps.signPlaybackUrl ?? ((key) => signStorageKey(key));

  return async function colorGradeRun(rawArgs: unknown, ctx: HandlerContext) {
    const params = colorGradeInput.parse(rawArgs);

    const parent = await readVideo(params.video_id);
    if (!parent) throw new Error(`color_grade: video ${params.video_id} not found`);
    if (!parent.storage_key) {
      throw new Error(`color_grade: video ${parent.id} has no storage_key`);
    }
    if (parent.project_id !== ctx.project_id) {
      throw new Error(
        `color_grade: video ${parent.id} belongs to project ${parent.project_id}, not ctx.project_id=${ctx.project_id}`,
      );
    }

    const parentUrl = await sign(parent.storage_key);
    const cubeText = generateLUT(params.preset);

    const childId = randomUUID();
    const outPath = `${parent.project_id}/${childId}.mp4`;
    const storageKey = `${BUCKETS.videos}/${outPath}`;

    const result = await runFfmpeg(
      [
        "-y",
        "-i",
        "in.mp4",
        "-vf",
        "lut3d=grade.cube",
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
        { name: "grade.cube", content: cubeText },
      ],
      [{ name: "out.mp4", bucket: BUCKETS.videos, storage_key: outPath }],
      {
        emit: stageForwarder(ctx),
        job_id: ctx.job_id,
        tool_name: "color_grade",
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
      preset: params.preset,
    } satisfies ColorGradeResult;
  };
}

export const colorGradeHandler = makeColorGradeHandler();

function firstOutput(outputs: FfmpegResultOutput[]): FfmpegResultOutput {
  const out = outputs[0];
  if (!out) throw new Error("color_grade: ffmpeg produced no output");
  return out;
}

function toNumber(n: unknown): number | null {
  if (n === null || n === undefined) return null;
  const v = typeof n === "number" ? n : Number(n);
  return Number.isFinite(v) ? v : null;
}
