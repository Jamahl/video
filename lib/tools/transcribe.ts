import "server-only";
import { createReadStream } from "node:fs";
import type { z } from "zod";
import { toFile } from "openai";
import { transcribeInput } from "@/lib/tools/schemas";
import { openai } from "@/lib/clients/openai";
import {
  defaultVideosRepo,
  IntelError,
  readShotMetadataCache,
  type VideosRepo,
} from "@/lib/repo/videos";
import { extractAudio, hasAudioTrack, type AudioExtraction } from "@/lib/intel/audio";
import { transcribeRequestHash } from "@/lib/intel/request-hash";
import type { Json } from "@/types/db";

// Handler for the `transcribe` tool (INTEL-3).
//   - Probes audio track; surfaces `no_audio_track` before we spend a Whisper
//     request on a clip that can't possibly produce anything.
//   - Extracts mono 16kHz mp3 via ffmpeg into a temp dir.
//   - Sends to OpenAI Whisper with `verbose_json` + word granularity.
//   - Caches the {text, segments, words, language, duration_s} payload on
//     videos.shot_metadata_json via the existing writeShotMetadataCache
//     pattern (request hash keyed by video + language + model).
// Inline execution per PRD §E.2 latency budget (3–10s).

export type TranscribeInput = z.infer<typeof transcribeInput>;

export type TranscribeSegment = {
  id: number;
  start_s: number;
  end_s: number;
  text: string;
};

export type TranscribeWord = {
  word: string;
  start_s: number;
  end_s: number;
};

export type TranscribeOutput = {
  text: string;
  language: string;
  duration_s: number;
  segments: TranscribeSegment[];
  words: TranscribeWord[];
  cached: boolean;
  request_hash: string;
};

export const TRANSCRIBE_MODEL = "whisper-1";

export type TranscribeDeps = {
  repo?: VideosRepo;
  probeAudio?: (url: string) => Promise<boolean>;
  extract?: (url: string) => Promise<AudioExtraction>;
  callWhisper?: (
    audio: AudioExtraction,
    language: string | undefined,
  ) => Promise<Omit<TranscribeOutput, "cached" | "request_hash">>;
};

export async function transcribe(
  raw: unknown,
  deps: TranscribeDeps = {},
): Promise<TranscribeOutput> {
  const input = transcribeInput.parse(raw);
  const repo = deps.repo ?? defaultVideosRepo();
  const probeAudio = deps.probeAudio ?? defaultProbeAudio;
  const extract = deps.extract ?? defaultExtract;
  const callWhisper = deps.callWhisper ?? defaultCallWhisper;

  const video = await repo.getById(input.video_id);
  const languageArg = input.language === "auto" ? undefined : input.language;

  const hash = transcribeRequestHash({
    video_id: video.id,
    storage_key: video.storage_key,
    language: input.language,
    model: TRANSCRIBE_MODEL,
  });

  const cached = repo.readShotMetadataCache
    ? repo.readShotMetadataCache(video, hash)
    : readShotMetadataCache(video, hash);
  if (cached && isTranscribePayload(cached.payload)) {
    return { ...cached.payload, cached: true, request_hash: hash };
  }

  const url = await repo.getPlaybackUrl(video);
  if (!(await probeAudio(url))) {
    throw new IntelError("no_audio_track", `video ${video.id} has no audio stream`);
  }

  const audio = await extract(url);
  try {
    const payload = await callWhisper(audio, languageArg);
    await repo.writeShotMetadataCache(video.id, hash, payload as unknown as Json);
    return { ...payload, cached: false, request_hash: hash };
  } finally {
    await audio.dispose();
  }
}

function isTranscribePayload(
  x: unknown,
): x is Omit<TranscribeOutput, "cached" | "request_hash"> {
  if (!x || typeof x !== "object") return false;
  const obj = x as Record<string, unknown>;
  return (
    typeof obj.text === "string" &&
    typeof obj.language === "string" &&
    typeof obj.duration_s === "number" &&
    Array.isArray(obj.segments) &&
    Array.isArray(obj.words)
  );
}

async function defaultProbeAudio(url: string): Promise<boolean> {
  return hasAudioTrack(url);
}

async function defaultExtract(url: string): Promise<AudioExtraction> {
  return extractAudio(url, { container: "mp3" });
}

async function defaultCallWhisper(
  audio: AudioExtraction,
  language: string | undefined,
): Promise<Omit<TranscribeOutput, "cached" | "request_hash">> {
  const client = openai();
  const filename = `audio.${audio.container}`;
  let file;
  try {
    file = await toFile(createReadStream(audio.path), filename, {
      type: audio.container === "mp3" ? "audio/mpeg" : "audio/webm",
    });
  } catch (err) {
    throw new IntelError(
      "whisper_api_failed",
      `failed to read audio file: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  let resp;
  try {
    resp = await client.audio.transcriptions.create({
      file,
      model: TRANSCRIBE_MODEL,
      response_format: "verbose_json",
      timestamp_granularities: ["word", "segment"],
      language,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    // OpenAI surfaces "audio file could not be decoded" + similar as 400s; map
    // them to no_audio_track so ORC can hit the PRD §E.5 playbook line.
    if (/no audio|empty|silent/i.test(msg)) {
      throw new IntelError("no_audio_track", msg);
    }
    throw new IntelError("whisper_api_failed", `whisper call failed: ${msg}`);
  }

  const segments: TranscribeSegment[] = Array.isArray(resp.segments)
    ? resp.segments.map((s) => ({
        id: s.id,
        start_s: s.start,
        end_s: s.end,
        text: s.text.trim(),
      }))
    : [];
  const words: TranscribeWord[] = Array.isArray(resp.words)
    ? resp.words.map((w) => ({ word: w.word, start_s: w.start, end_s: w.end }))
    : [];

  return {
    text: resp.text ?? "",
    language: resp.language ?? "auto",
    duration_s: typeof resp.duration === "number" ? resp.duration : 0,
    segments,
    words,
  };
}
