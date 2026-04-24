// KARD-2 — Shot selection (PRD §5 Stage 2).
//
// Given a video + object description, return the list of shot indices
// that plausibly contain the target. Downstream KARD stages (mask,
// anchor, propagate) run only on those shots — 3-5× fewer frames
// touched, 3-5× lower cost, meaningfully fewer places for VACE to
// hallucinate.
//
// Strategy per §5 Stage 2:
//   1. Resolve shots: explicit `shots` arg > cached shot_metadata.shots
//      > live sceneDetect.
//   2. For each shot, sample 2 frames (¼ and ¾ through the shot) and
//      ask GPT-4o vision "does this clip contain {object}?".
//   3. Keep shots whose confidence clears CONTAINS_THRESHOLD.
//
// Single-shot clips short-circuit to `{ selected: [0] }` with no VLM
// call. If the VLM flags no shots, we surface `object_not_found` so
// the caller can prompt the user to re-describe the object rather
// than silently running the pipeline on zero shots.

import "server-only";

import {
  defaultVideosRepo,
  IntelError,
  type ShotMetadataJson,
  type ShotMetadataShot,
  type VideoRow,
  type VideosRepo,
} from "@/lib/repo/videos";
import { openai } from "@/lib/clients/openai";
import { sampleFrameAt } from "@/lib/intel/keyframes";
import { detectShots as realDetectShots, type Shot } from "@/lib/intel/scene-detect";

export type ShotRange = {
  index: number;
  start_s: number;
  end_s: number;
};

export type ShotCheck = ShotRange & {
  contains: boolean;
  confidence: number;
  reason: string;
};

export type ShotSelection = {
  selected: number[];
  per_shot: ShotCheck[];
  source: "arg" | "metadata" | "scene_detect" | "fallback_single";
};

export type SelectShotsInput = {
  video_id: string;
  object_description: string;
  /** Pre-computed shot boundaries. Skip if you want the handler to resolve them. */
  shots?: ShotRange[];
};

export type ShotFrameSample = {
  /** Shot this frame belongs to. */
  shot_index: number;
  t_s: number;
  png: Buffer;
};

export type ShotVlmResult = {
  contains: boolean;
  confidence: number;
  reason: string;
};

export type SelectShotsDeps = {
  repo?: VideosRepo;
  /** Sample one frame at t_s. Used to build the per-shot probe. */
  sampleFrame?: (url: string, t_s: number) => Promise<Buffer>;
  /** Override PySceneDetect / ffmpeg shot detection for tests. */
  detectShotsFn?: (url: string) => Promise<Shot[]>;
  /** VLM call — yes/no per shot. Must return JSON-parseable output. */
  checkShot?: (
    frames: Buffer[],
    target: string,
  ) => Promise<ShotVlmResult>;
};

export const CONTAINS_THRESHOLD = 0.5;
export const FRAMES_PER_SHOT = 2;
export const SHOT_SELECT_MODEL = "gpt-4o-mini";

export async function selectShots(
  input: SelectShotsInput,
  deps: SelectShotsDeps = {},
): Promise<ShotSelection> {
  if (!input.video_id) {
    throw new IntelError("video_not_found", "selectShots: video_id required");
  }
  if (!input.object_description?.trim()) {
    throw new IntelError(
      "vision_api_failed",
      "selectShots: object_description required",
    );
  }

  const repo = deps.repo ?? defaultVideosRepo();
  const sampleFrame = deps.sampleFrame ?? sampleFrameAt;
  const detectShotsFn = deps.detectShotsFn ?? ((url: string) => realDetectShots(url));
  const checkShot = deps.checkShot ?? defaultCheckShot;

  const video = await repo.getById(input.video_id);
  const url = await repo.getPlaybackUrl(video);

  const { shots, source } = await resolveShots(
    input.shots,
    video,
    url,
    detectShotsFn,
  );

  // Single-shot clip: no selection needed — run the whole thing.
  if (shots.length <= 1) {
    const only: ShotCheck = {
      index: shots[0]?.index ?? 0,
      start_s: shots[0]?.start_s ?? 0,
      end_s: shots[0]?.end_s ?? (video.duration_s ?? 0),
      contains: true,
      confidence: 1,
      reason: "single-shot clip — full-video pass",
    };
    return {
      selected: [only.index],
      per_shot: [only],
      source,
    };
  }

  const per_shot: ShotCheck[] = [];
  for (const shot of shots) {
    const timestamps = probeTimestampsForShot(shot);
    const frames: Buffer[] = [];
    for (const t of timestamps) {
      try {
        frames.push(await sampleFrame(url, t));
      } catch (err) {
        throw new IntelError(
          "ffmpeg_failed",
          `shot ${shot.index} frame@${t.toFixed(2)}s failed: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    }
    if (frames.length === 0) {
      per_shot.push({
        ...shot,
        contains: false,
        confidence: 0,
        reason: "no frames sampled",
      });
      continue;
    }
    const vlm = await checkShot(frames, input.object_description);
    per_shot.push({
      ...shot,
      contains: vlm.contains && vlm.confidence >= CONTAINS_THRESHOLD,
      confidence: vlm.confidence,
      reason: vlm.reason,
    });
  }

  const selected = per_shot.filter((s) => s.contains).map((s) => s.index);
  if (selected.length === 0) {
    throw new IntelError(
      "vision_api_failed",
      `object_not_found_in_any_shot: "${input.object_description}"`,
    );
  }
  return { selected, per_shot, source };
}

async function resolveShots(
  argShots: ShotRange[] | undefined,
  video: VideoRow,
  url: string,
  detectShotsFn: (url: string) => Promise<Shot[]>,
): Promise<{ shots: ShotRange[]; source: ShotSelection["source"] }> {
  if (argShots && argShots.length > 0) {
    return { shots: [...argShots], source: "arg" };
  }

  const meta = (video.shot_metadata_json ?? {}) as ShotMetadataJson;
  const cached = Array.isArray(meta.shots) ? meta.shots : [];
  if (cached.length > 0) {
    return {
      shots: cached.map((s: ShotMetadataShot) => ({
        index: s.index,
        start_s: s.start_s,
        end_s: s.end_s,
      })),
      source: "metadata",
    };
  }

  let detected: Shot[];
  try {
    detected = await detectShotsFn(url);
  } catch (err) {
    if (err instanceof IntelError) throw err;
    throw new IntelError(
      "codec_unsupported",
      `scene detection failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  if (detected.length > 0) {
    return {
      shots: detected.map((s) => ({
        index: s.index,
        start_s: s.start_s,
        end_s: s.end_s,
      })),
      source: "scene_detect",
    };
  }
  // No shots detectable — fall back to a single-shot spanning the clip.
  return {
    shots: [{ index: 0, start_s: 0, end_s: video.duration_s ?? 0 }],
    source: "fallback_single",
  };
}

/**
 * Two probe points per shot: ¼ and ¾ through. Tight-enough to catch
 * objects that appear briefly, wide-enough to avoid boundary frames.
 */
export function probeTimestampsForShot(shot: ShotRange): number[] {
  const span = Math.max(0, shot.end_s - shot.start_s);
  if (!Number.isFinite(span) || span <= 0) {
    return [Math.max(0, shot.start_s)];
  }
  return Array.from(
    { length: FRAMES_PER_SHOT },
    (_, i) => shot.start_s + ((i + 1) / (FRAMES_PER_SHOT + 1)) * span,
  );
}

async function defaultCheckShot(
  frames: Buffer[],
  target: string,
): Promise<ShotVlmResult> {
  const client = openai();
  type ContentPart =
    | { type: "text"; text: string }
    | {
        type: "image_url";
        image_url: { url: string; detail: "low" | "high" | "auto" };
      };
  const content: ContentPart[] = [
    {
      type: "text",
      text:
        `You are checking whether a specific object appears in a video clip, given ${frames.length} keyframes sampled from the shot.\n\n` +
        `Target object: "${target}"\n\n` +
        `Respond with strict JSON (no markdown fences):\n` +
        `{ "contains": boolean, "confidence": number 0-1, "reason": "one short sentence" }\n\n` +
        `"contains" is true only if the specific target object is clearly visible. Generic lookalikes do not count.`,
    },
  ];
  for (const png of frames) {
    content.push({
      type: "image_url",
      image_url: {
        url: `data:image/png;base64,${png.toString("base64")}`,
        detail: "low",
      },
    });
  }

  let resp;
  try {
    resp = await client.chat.completions.create({
      model: SHOT_SELECT_MODEL,
      response_format: { type: "json_object" },
      temperature: 0,
      messages: [{ role: "user", content }],
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new IntelError("vision_api_failed", `shot-select vlm failed: ${msg}`);
  }

  const text = resp.choices[0]?.message?.content?.trim();
  if (!text) {
    throw new IntelError(
      "vision_api_failed",
      "shot-select vlm returned empty content",
    );
  }
  return parseShotVlm(text);
}

export function parseShotVlm(raw: string): ShotVlmResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new IntelError(
      "vision_api_failed",
      `shot-select vlm returned non-JSON: ${raw.slice(0, 200)}`,
    );
  }
  if (!parsed || typeof parsed !== "object") {
    throw new IntelError("vision_api_failed", "shot-select vlm non-object");
  }
  const o = parsed as Record<string, unknown>;
  const contains = typeof o.contains === "boolean" ? o.contains : false;
  const confidenceRaw = o.confidence;
  const confidence =
    typeof confidenceRaw === "number" && Number.isFinite(confidenceRaw)
      ? Math.max(0, Math.min(1, confidenceRaw))
      : 0;
  const reason = typeof o.reason === "string" ? o.reason : "";
  return { contains, confidence, reason };
}
