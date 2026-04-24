import "server-only";
import type { z } from "zod";
import { describeVideoInput } from "@/lib/tools/schemas";
import { openai } from "@/lib/clients/openai";
import { visionDescriberPrompt } from "@/prompts/vision-describer";
import {
  defaultVideosRepo,
  IntelError,
  type VideoRow,
  type VideosRepo,
} from "@/lib/repo/videos";
import { sampleKeyframes, type SampledKeyframe } from "@/lib/intel/keyframes";
import { describeVideoRequestHash } from "@/lib/intel/request-hash";
import type { Json } from "@/types/db";

// Handler for the `describe_video` tool (INTEL-1).
//   - Samples N keyframes via ffmpeg (4 brief / 8 full).
//   - Calls GPT-4o vision with prompts/vision-describer.ts.
//   - Caches result on videos.shot_metadata_json keyed by a request hash.
// Cache hits skip both ffmpeg and the vision API. Retry policy lives in the
// ORC dispatcher — this handler raises IntelError on failure.

export type DescribeVideoInput = z.infer<typeof describeVideoInput>;

export type DescribeVideoShotSummary = {
  index: number;
  start_s: number;
  end_s: number;
  summary: string;
};

export type DescribeVideoOutput = {
  summary: string;
  objects: string[];
  shots: DescribeVideoShotSummary[];
  cached: boolean;
  request_hash: string;
};

export const DESCRIBE_VIDEO_KEYFRAMES_BY_DETAIL = {
  brief: 4,
  full: 8,
} as const;

export type DescribeVideoDeps = {
  /** Inject a VideosRepo — defaults to the Supabase-backed stub. */
  repo?: VideosRepo;
  /**
   * ffmpeg keyframe sampler. Takes a signed URL or a local path; returns
   * one PNG buffer per sampled timestamp.
   */
  sampleFrames?: (url: string, n: number) => Promise<SampledKeyframe[]>;
  /**
   * GPT-4o vision call. Returns the parsed payload ready for caching; any
   * transport / parse error must surface as IntelError('vision_api_failed').
   */
  callVision?: (
    prompt: string,
    frames: SampledKeyframe[],
  ) => Promise<{ summary: string; objects: string[]; shots: DescribeVideoShotSummary[] }>;
};

export async function describeVideo(
  raw: unknown,
  deps: DescribeVideoDeps = {},
): Promise<DescribeVideoOutput> {
  const input = describeVideoInput.parse(raw);
  const repo = deps.repo ?? defaultVideosRepo();
  const sampleFrames = deps.sampleFrames ?? defaultSampleFrames;
  const callVision = deps.callVision ?? defaultCallVision;

  const video = await repo.getById(input.video_id);

  const n_keyframes = DESCRIBE_VIDEO_KEYFRAMES_BY_DETAIL[input.detail];
  const hash = describeVideoRequestHash({
    video_id: video.id,
    storage_key: video.storage_key,
    detail: input.detail,
    n_keyframes,
  });

  const cached = repo.readShotMetadataCache(video, hash);
  if (cached && isDescribeVideoPayload(cached.payload)) {
    return { ...cached.payload, cached: true, request_hash: hash };
  }

  const url = await repo.getPlaybackUrl(video);
  const frames = await sampleFrames(url, n_keyframes);
  if (frames.length === 0) {
    throw new IntelError("ffmpeg_failed", "keyframe sampler returned 0 frames");
  }
  const prompt = visionDescriberPrompt({
    n_keyframes: frames.length,
    multi_shot: frames.length > 4,
  });
  const result = await callVision(prompt, frames);

  const payload: Omit<DescribeVideoOutput, "cached" | "request_hash"> = {
    summary: result.summary,
    objects: result.objects,
    shots: result.shots,
  };
  await repo.writeShotMetadataCache(video.id, hash, payload as unknown as Json);
  return { ...payload, cached: false, request_hash: hash };
}

// Small in-memory VideosRepo — used by the accuracy harness and by tests
// that want to exercise the full handler without touching Supabase.
export function memoryVideosRepo(videos: VideoRow[]): VideosRepo {
  const byId = new Map(videos.map((v) => [v.id, structuredClone(v)] as const));
  return {
    async getById(id) {
      const v = byId.get(id);
      if (!v) throw new IntelError("video_not_found", `video ${id} not in memory repo`);
      return v;
    },
    async getPlaybackUrl(v) {
      if (v.video_url) return v.video_url;
      throw new IntelError("video_not_found", `memory repo video ${v.id} missing url`);
    },
    readShotMetadataCache(v, hash) {
      const meta = (v.shot_metadata_json ?? {}) as {
        cache?: Record<string, { hash: string; created_at: string; payload: Json }>;
      };
      return meta.cache?.[hash];
    },
    async writeShotMetadataCache(id, hash, payload) {
      const v = byId.get(id);
      if (!v) throw new IntelError("video_not_found", `video ${id} not in memory repo`);
      const meta = (v.shot_metadata_json ?? {}) as {
        cache?: Record<string, { hash: string; created_at: string; payload: Json }>;
      };
      const cache = { ...(meta.cache ?? {}) };
      cache[hash] = { hash, created_at: new Date().toISOString(), payload };
      v.shot_metadata_json = { ...meta, cache } as unknown as Json;
    },
    async setShots(id, shots) {
      const v = byId.get(id);
      if (!v) throw new IntelError("video_not_found", `video ${id} not in memory repo`);
      const meta = (v.shot_metadata_json ?? {}) as Record<string, unknown>;
      v.shot_metadata_json = {
        ...meta,
        shots,
        shots_updated_at: new Date().toISOString(),
      } as unknown as Json;
    },
  };
}

function isDescribeVideoPayload(
  x: unknown,
): x is Omit<DescribeVideoOutput, "cached" | "request_hash"> {
  if (!x || typeof x !== "object") return false;
  const obj = x as Record<string, unknown>;
  return (
    typeof obj.summary === "string" &&
    Array.isArray(obj.objects) &&
    obj.objects.every((o) => typeof o === "string") &&
    Array.isArray(obj.shots)
  );
}

async function defaultSampleFrames(
  url: string,
  n: number,
): Promise<SampledKeyframe[]> {
  return sampleKeyframes(url, { n });
}

export const DESCRIBE_VIDEO_MODEL = "gpt-5.4-2026-03-05";

async function defaultCallVision(
  prompt: string,
  frames: SampledKeyframe[],
): Promise<{ summary: string; objects: string[]; shots: DescribeVideoShotSummary[] }> {
  const client = openai();
  const content: Array<
    | { type: "text"; text: string }
    | { type: "image_url"; image_url: { url: string; detail: "low" | "high" | "auto" } }
  > = [
    {
      type: "text",
      text:
        prompt +
        "\n\nRespond with strict JSON matching this schema (no markdown fences):\n" +
        `{\n  "summary": string,\n  "objects": string[],\n  "shots": [{ "index": int, "start_s": number, "end_s": number, "summary": string }]\n}\n` +
        `If the clip is a single shot, return an empty "shots" array.`,
    },
  ];
  for (const f of frames) {
    const b64 = f.png.toString("base64");
    content.push({
      type: "image_url",
      image_url: { url: `data:image/png;base64,${b64}`, detail: "high" },
    });
  }

  let resp;
  try {
    resp = await client.chat.completions.create({
      model: DESCRIBE_VIDEO_MODEL,
      response_format: { type: "json_object" },
      temperature: 0.2,
      messages: [{ role: "user", content }],
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new IntelError("vision_api_failed", `gpt-4o vision call failed: ${msg}`);
  }

  const text = resp.choices[0]?.message?.content?.trim();
  if (!text) {
    throw new IntelError("vision_api_failed", "vision API returned empty content");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new IntelError("vision_api_failed", `vision API returned non-JSON: ${text.slice(0, 200)}`);
  }
  if (!parsed || typeof parsed !== "object") {
    throw new IntelError("vision_api_failed", "vision API returned non-object JSON");
  }
  const o = parsed as Record<string, unknown>;
  const summary = typeof o.summary === "string" ? o.summary : "";
  const objects = Array.isArray(o.objects)
    ? o.objects.filter((x): x is string => typeof x === "string")
    : [];
  const shotsRaw = Array.isArray(o.shots) ? o.shots : [];
  const shots: DescribeVideoShotSummary[] = shotsRaw
    .filter((s): s is Record<string, unknown> => !!s && typeof s === "object")
    .map((s, i) => ({
      index: typeof s.index === "number" ? s.index : i,
      start_s: typeof s.start_s === "number" ? s.start_s : 0,
      end_s: typeof s.end_s === "number" ? s.end_s : 0,
      summary: typeof s.summary === "string" ? s.summary : "",
    }));

  if (!summary) {
    throw new IntelError("vision_api_failed", "vision API returned no summary");
  }
  return { summary, objects, shots };
}
