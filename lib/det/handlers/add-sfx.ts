// DET-8b: add_sfx tool handler.
//
// Overlays a one-shot sound effect at `at_s` on top of the parent's
// existing audio. No ducking — SFX are already shaped to sit above dialog,
// and mixing feels crisper without a compressor chewing on the attack.
//
// Filter graph:
//   [0:a]aresample=48000[voice];
//   [1:a]aresample=48000,adelay=<ms>|<ms>,volume=<gain>[sfx];
//   [voice][sfx]amix=inputs=2:duration=first:dropout_transition=0:
//               normalize=0[aout]

import "server-only";
import { randomUUID } from "node:crypto";
import type { z } from "zod";

import { addSfxInput } from "@/lib/tools/schemas";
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
import { sfxStorageKey, type SfxName } from "@/lib/det/audio/library";
import { dbToLinear } from "./add-music";

export type AddSfxInput = z.infer<typeof addSfxInput>;

export type AddSfxResult = {
  video_id: string;
  video_url: string;
  parent_id: string;
  duration_s: number | null;
  storage_key: string;
  sfx: SfxName;
  at_s: number;
};

export type AddSfxDeps = {
  ffmpeg?: RunFfmpegDeps;
  getVideo?: (id: string) => Promise<VideoRow | null>;
  createVideo?: typeof createVideo;
  signPlaybackUrl?: (storageKey: string) => Promise<string>;
};

export function makeAddSfxHandler(deps: AddSfxDeps = {}): HandlerFn {
  const readVideo = deps.getVideo ?? ((id) => getVideo(id));
  const writeVideo = deps.createVideo ?? createVideo;
  const sign = deps.signPlaybackUrl ?? ((key) => signStorageKey(key));

  return async function addSfxRun(rawArgs: unknown, ctx: HandlerContext) {
    const params = addSfxInput.parse(rawArgs);

    const parent = await readVideo(params.video_id);
    if (!parent) throw new Error(`add_sfx: video ${params.video_id} not found`);
    if (!parent.storage_key) {
      throw new Error(`add_sfx: video ${parent.id} has no storage_key`);
    }
    if (parent.project_id !== ctx.project_id) {
      throw new Error(
        `add_sfx: video ${parent.id} belongs to project ${parent.project_id}, not ctx.project_id=${ctx.project_id}`,
      );
    }

    const parentUrl = await sign(parent.storage_key);
    const sfxUrl = await sign(sfxStorageKey(params.sfx));
    const gain = dbToLinear(params.volume_db);

    const childId = randomUUID();
    const outPath = `${parent.project_id}/${childId}.mp4`;
    const storageKey = `${BUCKETS.videos}/${outPath}`;

    const filter = buildSfxFilter({ atS: params.at_s, sfxGain: gain });

    const result = await runFfmpeg(
      [
        "-y",
        "-i",
        "in.mp4",
        "-i",
        "sfx.mp3",
        "-filter_complex",
        filter,
        "-map",
        "0:v",
        "-map",
        "[aout]",
        "-c:v",
        "copy",
        "-c:a",
        "aac",
        "-b:a",
        "192k",
        "-movflags",
        "+faststart",
        "out.mp4",
      ],
      [
        { url: parentUrl, name: "in.mp4" },
        { url: sfxUrl, name: "sfx.mp3" },
      ],
      [{ name: "out.mp4", bucket: BUCKETS.videos, storage_key: outPath }],
      {
        emit: stageForwarder(ctx),
        job_id: ctx.job_id,
        tool_name: "add_sfx",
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
      sfx: params.sfx,
      at_s: params.at_s,
    } satisfies AddSfxResult;
  };
}

export const addSfxHandler = makeAddSfxHandler();

export function buildSfxFilter(opts: { atS: number; sfxGain: number }): string {
  const delayMs = Math.max(0, Math.round(opts.atS * 1000));
  const gain = fmt(opts.sfxGain);
  // adelay needs a per-channel value; "<ms>|<ms>" covers stereo.
  return [
    "[0:a]aresample=48000[voice]",
    `[1:a]aresample=48000,adelay=${delayMs}|${delayMs},volume=${gain}[sfx]`,
    "[voice][sfx]amix=inputs=2:duration=first:dropout_transition=0:normalize=0[aout]",
  ].join(";");
}

function firstOutput(outputs: FfmpegResultOutput[]): FfmpegResultOutput {
  const out = outputs[0];
  if (!out) throw new Error("add_sfx: ffmpeg produced no output");
  return out;
}

function fmt(n: number): string {
  return Number.parseFloat(n.toFixed(6)).toString();
}

function toNumber(n: unknown): number | null {
  if (n === null || n === undefined) return null;
  const v = typeof n === "number" ? n : Number(n);
  return Number.isFinite(v) ? v : null;
}
