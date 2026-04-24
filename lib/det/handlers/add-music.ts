// DET-8a: add_music tool handler.
//
// Mixes a library vibe track underneath the parent's existing audio.
// When `duck_voice=true`, a sidechaincompress routes the parent's audio
// as the trigger so the music ducks whenever the voice is present.
//
// Filter graph (ducking path):
//   [0:a]aresample=48000,asplit=2[voice0][voice1];
//   [1:a]aresample=48000,volume=<gain>,aloop=loop=-1:size=9e9,
//        atrim=end=<dur>,asetpts=PTS-STARTPTS[music];
//   [music][voice0]sidechaincompress=threshold=0.05:ratio=8:
//        attack=5:release=300[music_ducked];
//   [voice1][music_ducked]amix=inputs=2:duration=first:
//        dropout_transition=0:normalize=0[aout]

import "server-only";
import { randomUUID } from "node:crypto";
import type { z } from "zod";

import { addMusicInput } from "@/lib/tools/schemas";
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
import { musicStorageKey, type MusicVibe } from "@/lib/det/audio/library";

export type AddMusicInput = z.infer<typeof addMusicInput>;

export type AddMusicResult = {
  video_id: string;
  video_url: string;
  parent_id: string;
  duration_s: number | null;
  storage_key: string;
  vibe: MusicVibe;
  ducked: boolean;
};

export type AddMusicDeps = {
  ffmpeg?: RunFfmpegDeps;
  getVideo?: (id: string) => Promise<VideoRow | null>;
  createVideo?: typeof createVideo;
  signPlaybackUrl?: (storageKey: string) => Promise<string>;
};

// Defaults modelled on the SoundCloud ducking preset — aggressive enough to
// dip under a dialog track without pumping, gentle enough not to squash the
// attack of a music cue.
const SIDECHAIN = "sidechaincompress=threshold=0.05:ratio=8:attack=5:release=300";

export function makeAddMusicHandler(deps: AddMusicDeps = {}): HandlerFn {
  const readVideo = deps.getVideo ?? ((id) => getVideo(id));
  const writeVideo = deps.createVideo ?? createVideo;
  const sign = deps.signPlaybackUrl ?? ((key) => signStorageKey(key));

  return async function addMusicRun(rawArgs: unknown, ctx: HandlerContext) {
    const params = addMusicInput.parse(rawArgs);

    const parent = await readVideo(params.video_id);
    if (!parent) throw new Error(`add_music: video ${params.video_id} not found`);
    if (!parent.storage_key) {
      throw new Error(`add_music: video ${parent.id} has no storage_key`);
    }
    if (parent.project_id !== ctx.project_id) {
      throw new Error(
        `add_music: video ${parent.id} belongs to project ${parent.project_id}, not ctx.project_id=${ctx.project_id}`,
      );
    }
    const parentDuration = toNumber(parent.duration_s);
    if (parentDuration === null || parentDuration <= 0) {
      throw new Error(
        `add_music: parent video duration_s is missing or non-positive; ffmpeg atrim needs a bounded window`,
      );
    }

    const parentUrl = await sign(parent.storage_key);
    const musicUrl = await sign(musicStorageKey(params.vibe));
    const musicGain = dbToLinear(params.volume_db);

    const childId = randomUUID();
    const outPath = `${parent.project_id}/${childId}.mp4`;
    const storageKey = `${BUCKETS.videos}/${outPath}`;

    const filter = buildMusicFilter({
      durationS: parentDuration,
      musicGain,
      duck: params.duck_voice,
    });

    const result = await runFfmpeg(
      [
        "-y",
        "-i",
        "in.mp4",
        // `-stream_loop -1` loops the mp3 demuxer so the music covers any
        // parent length without needing a sample-count aloop inside the
        // filter graph (that op caps at int32).
        "-stream_loop",
        "-1",
        "-i",
        "music.mp3",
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
        { url: musicUrl, name: "music.mp3" },
      ],
      [{ name: "out.mp4", bucket: BUCKETS.videos, storage_key: outPath }],
      {
        emit: stageForwarder(ctx),
        job_id: ctx.job_id,
        tool_name: "add_music",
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
      duration_s: parentDuration,
      aspect_ratio: parent.aspect_ratio,
    });

    return {
      video_id: child.id,
      video_url: out.signed_url,
      parent_id: parent.id,
      duration_s: parentDuration,
      storage_key: storageKey,
      vibe: params.vibe,
      ducked: params.duck_voice,
    } satisfies AddMusicResult;
  };
}

export const addMusicHandler = makeAddMusicHandler();

/**
 * Assemble the -filter_complex string for add_music. Exposed so unit tests
 * can assert the exact wiring without running ffmpeg.
 */
export function buildMusicFilter(opts: {
  durationS: number;
  musicGain: number;
  duck: boolean;
}): string {
  const gain = fmt(opts.musicGain);
  const dur = fmt(opts.durationS);
  // Parent is `[0]`, looped music is `[1]` (see `-stream_loop -1` in handler).
  // atrim clamps the music to the parent's length.
  const musicChain = `[1:a]aresample=48000,volume=${gain},atrim=end=${dur},asetpts=PTS-STARTPTS[music]`;
  if (opts.duck) {
    return [
      "[0:a]aresample=48000,asplit=2[voice0][voice1]",
      musicChain,
      `[music][voice0]${SIDECHAIN}[music_ducked]`,
      "[voice1][music_ducked]amix=inputs=2:duration=first:dropout_transition=0:normalize=0[aout]",
    ].join(";");
  }
  return [
    "[0:a]aresample=48000[voice]",
    musicChain,
    "[voice][music]amix=inputs=2:duration=first:dropout_transition=0:normalize=0[aout]",
  ].join(";");
}

export function dbToLinear(db: number): number {
  return Math.pow(10, db / 20);
}

function fmt(n: number): string {
  return Number.parseFloat(n.toFixed(6)).toString();
}

function firstOutput(outputs: FfmpegResultOutput[]): FfmpegResultOutput {
  const out = outputs[0];
  if (!out) throw new Error("add_music: ffmpeg produced no output");
  return out;
}

function toNumber(n: unknown): number | null {
  if (n === null || n === undefined) return null;
  const v = typeof n === "number" ? n : Number(n);
  return Number.isFinite(v) ? v : null;
}
