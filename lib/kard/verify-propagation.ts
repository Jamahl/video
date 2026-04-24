// KARD-7 support — URL-based propagation verifier.
//
// verify_edit (INTEL-4) takes two video row IDs via VideosRepo. Inside
// the edit_region pipeline the propagated clip is still ephemeral (a
// Replicate CDN URL, not yet a `videos` row) when we decide whether
// to retry. This helper runs the same §E.3.3 verifier against two
// URLs directly — same prompt, same scoring, no DB round-trip.
//
// The retry policy sits in edit-region.ts, not here. This module is
// stateless.

import "server-only";

import { openai } from "@/lib/clients/openai";
import { probeDurationSeconds, sampleFrameAt } from "@/lib/intel/keyframes";
import { visionVerifierPrompt } from "@/prompts/vision-verifier";
import { IntelError } from "@/lib/repo/videos";
import {
  VERIFY_EDIT_KEYFRAMES,
  VERIFY_EDIT_FAIL_THRESHOLD,
  VERIFY_EDIT_MODEL,
  parseVerifierResponse,
  reconcileVerdict,
  type VerifyEditOutput,
  type VerifyFramePair,
} from "@/lib/tools/verify-edit";

export type VerifyPropagationInput = {
  sourceVideoUrl: string;
  propagatedVideoUrl: string;
  instruction: string;
  maskPreviewUrl?: string;
  /** Override paired-frame count. Default matches verify_edit (4). */
  keyframes?: number;
};

export type VerifyPropagationDeps = {
  samplePairedFrames?: (
    sourceUrl: string,
    editedUrl: string,
    n: number,
  ) => Promise<VerifyFramePair[]>;
  callVision?: (
    prompt: string,
    frames: VerifyFramePair[],
  ) => Promise<VerifyEditOutput>;
};

export async function verifyPropagation(
  input: VerifyPropagationInput,
  deps: VerifyPropagationDeps = {},
): Promise<VerifyEditOutput> {
  if (!input.sourceVideoUrl) {
    throw new IntelError("video_not_found", "sourceVideoUrl required");
  }
  if (!input.propagatedVideoUrl) {
    throw new IntelError("video_not_found", "propagatedVideoUrl required");
  }
  if (!input.instruction?.trim()) {
    throw new IntelError("vision_api_failed", "instruction required");
  }

  const n = input.keyframes ?? VERIFY_EDIT_KEYFRAMES;
  const sampleFrames = deps.samplePairedFrames ?? defaultSamplePairedFrames;
  const callVision = deps.callVision ?? defaultCallVision;

  const frames = await sampleFrames(
    input.sourceVideoUrl,
    input.propagatedVideoUrl,
    n,
  );
  if (frames.length === 0) {
    throw new IntelError(
      "ffmpeg_failed",
      "propagation verifier: keyframe sampler returned 0 pairs",
    );
  }

  const prompt = visionVerifierPrompt({
    instruction: input.instruction,
    mask_preview_url: input.maskPreviewUrl,
  });
  const raw = await callVision(prompt, frames);
  return reconcileVerdict(raw);
}

async function defaultSamplePairedFrames(
  sourceUrl: string,
  editedUrl: string,
  n: number,
): Promise<VerifyFramePair[]> {
  const [srcDur, edDur] = await Promise.all([
    probeDurationSeconds(sourceUrl),
    probeDurationSeconds(editedUrl),
  ]);
  if (!Number.isFinite(srcDur) || srcDur <= 0) {
    throw new IntelError("ffmpeg_failed", `source duration invalid: ${srcDur}`);
  }
  if (!Number.isFinite(edDur) || edDur <= 0) {
    throw new IntelError("ffmpeg_failed", `edited duration invalid: ${edDur}`);
  }
  const shared = Math.min(srcDur, edDur);
  const timestamps = Array.from(
    { length: n },
    (_, i) => ((i + 0.5) / n) * shared,
  );
  const pairs: VerifyFramePair[] = [];
  for (const t_s of timestamps) {
    const [source, edited] = await Promise.all([
      sampleFrameAt(sourceUrl, t_s),
      sampleFrameAt(editedUrl, t_s),
    ]);
    pairs.push({ t_s, original: source, edited });
  }
  return pairs;
}

async function defaultCallVision(
  prompt: string,
  frames: VerifyFramePair[],
): Promise<VerifyEditOutput> {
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
        prompt +
        "\n\nBelow: original keyframes immediately followed by edited keyframes at matched timestamps.",
    },
  ];
  for (const pair of frames) {
    content.push({
      type: "text",
      text: `Pair @ t=${pair.t_s.toFixed(2)}s — original:`,
    });
    content.push({
      type: "image_url",
      image_url: {
        url: `data:image/png;base64,${pair.original.toString("base64")}`,
        detail: "high",
      },
    });
    content.push({ type: "text", text: "edited:" });
    content.push({
      type: "image_url",
      image_url: {
        url: `data:image/png;base64,${pair.edited.toString("base64")}`,
        detail: "high",
      },
    });
  }
  let resp;
  try {
    resp = await client.chat.completions.create({
      model: VERIFY_EDIT_MODEL,
      response_format: { type: "json_object" },
      temperature: 0.1,
      messages: [{ role: "user", content }],
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new IntelError("vision_api_failed", `verifier call failed: ${msg}`);
  }
  const text = resp.choices[0]?.message?.content?.trim();
  if (!text) {
    throw new IntelError(
      "vision_api_failed",
      "propagation verifier returned empty content",
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new IntelError(
      "vision_api_failed",
      `propagation verifier returned non-JSON: ${text.slice(0, 200)}`,
    );
  }
  return parseVerifierResponse(parsed);
}

export { VERIFY_EDIT_FAIL_THRESHOLD };
