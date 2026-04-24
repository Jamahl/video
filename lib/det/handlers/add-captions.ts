// DET-6: add_captions tool handler.
//
// Calls INTEL-3 transcribe (word-level timestamps, cached on
// videos.shot_metadata_json), packs the words into caption lines, renders
// an ASS v4.00+ subtitle file, and burns it onto the source clip via
// ffmpeg's `subtitles` filter.
//
// The ASS file is passed into runFfmpeg as an inline-content input so no
// separate storage round-trip is needed.

import "server-only";
import { randomUUID } from "node:crypto";
import type { z } from "zod";

import { addCaptionsInput } from "@/lib/tools/schemas";
import { BUCKETS } from "@/lib/clients/supabase";
import { signStorageKey } from "@/lib/storage";
import {
  runFfmpeg,
  type FfmpegResultOutput,
  type RunFfmpegDeps,
} from "@/lib/det/ffmpeg";
import type { HandlerContext, HandlerFn } from "@/lib/tools/dispatch";
import { createVideo, getVideo, type VideoRow } from "@/lib/repo/videos";
import {
  transcribe as defaultTranscribe,
  type TranscribeOutput,
} from "@/lib/tools/transcribe";

import { stageForwarder } from "./emit";
import { packLines, renderASS } from "./captions/ass";
import { CAPTION_STYLES, type CaptionStyleName } from "./captions/styles";

export type AddCaptionsInput = z.infer<typeof addCaptionsInput>;

export type AddCaptionsResult = {
  video_id: string;
  video_url: string;
  parent_id: string;
  duration_s: number | null;
  storage_key: string;
  style: CaptionStyleName;
  line_count: number;
  transcript_cached: boolean;
};

export type AddCaptionsDeps = {
  ffmpeg?: RunFfmpegDeps;
  getVideo?: (id: string) => Promise<VideoRow | null>;
  createVideo?: typeof createVideo;
  signPlaybackUrl?: (storageKey: string) => Promise<string>;
  /** INTEL-3 entry point. Overridable for tests. */
  transcribe?: (input: { video_id: string; language: string }) => Promise<TranscribeOutput>;
};

export function makeAddCaptionsHandler(deps: AddCaptionsDeps = {}): HandlerFn {
  const readVideo = deps.getVideo ?? ((id) => getVideo(id));
  const writeVideo = deps.createVideo ?? createVideo;
  const sign = deps.signPlaybackUrl ?? ((key) => signStorageKey(key));
  const transcribe = deps.transcribe ?? ((input) => defaultTranscribe(input));

  return async function addCaptionsRun(rawArgs: unknown, ctx: HandlerContext) {
    const params = addCaptionsInput.parse(rawArgs);
    const style = CAPTION_STYLES[params.style];

    const parent = await readVideo(params.video_id);
    if (!parent) throw new Error(`add_captions: video ${params.video_id} not found`);
    if (!parent.storage_key) {
      throw new Error(`add_captions: video ${parent.id} has no storage_key`);
    }
    if (parent.project_id !== ctx.project_id) {
      throw new Error(
        `add_captions: video ${parent.id} belongs to project ${parent.project_id}, not ctx.project_id=${ctx.project_id}`,
      );
    }

    await ctx.emitStage("transcribing", { message: "Fetching / generating transcript" });
    const transcript = await transcribe({ video_id: parent.id, language: "auto" });
    if (transcript.words.length === 0) {
      throw new Error("add_captions: transcript has no words — cannot render captions");
    }

    const lines = packLines(transcript.words, params.max_words_per_line);
    const assText = renderASS(lines, { style, position: params.position });

    const parentUrl = await sign(parent.storage_key);
    const childId = randomUUID();
    const outPath = `${parent.project_id}/${childId}.mp4`;
    const storageKey = `${BUCKETS.videos}/${outPath}`;

    // `subtitles=` takes a filename relative to ffmpeg's cwd — runFfmpeg's
    // workdir = cwd. No escaping needed when we control the name.
    const result = await runFfmpeg(
      [
        "-y",
        "-i",
        "in.mp4",
        "-vf",
        "subtitles=captions.ass",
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
        { name: "captions.ass", content: assText },
      ],
      [{ name: "out.mp4", bucket: BUCKETS.videos, storage_key: outPath }],
      {
        emit: stageForwarder(ctx),
        job_id: ctx.job_id,
        tool_name: "add_captions",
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
      line_count: lines.length,
      transcript_cached: transcript.cached,
    } satisfies AddCaptionsResult;
  };
}

export const addCaptionsHandler = makeAddCaptionsHandler();

function firstOutput(outputs: FfmpegResultOutput[]): FfmpegResultOutput {
  const out = outputs[0];
  if (!out) throw new Error("add_captions: ffmpeg produced no output");
  return out;
}

function toNumber(n: unknown): number | null {
  if (n === null || n === undefined) return null;
  const v = typeof n === "number" ? n : Number(n);
  return Number.isFinite(v) ? v : null;
}
