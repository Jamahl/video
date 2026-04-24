import "server-only";
import type { z } from "zod";
import { verifyEditInput } from "@/lib/tools/schemas";
import { openai } from "@/lib/clients/openai";
import { visionVerifierPrompt } from "@/prompts/vision-verifier";
import {
  defaultVideosRepo,
  IntelError,
  type VideoRow,
  type VideosRepo,
} from "@/lib/repo/videos";
import { probeDurationSeconds, sampleFrameAt } from "@/lib/intel/keyframes";

// Handler for the `verify_edit` tool (INTEL-4).
//   - Fetches parent + edited videos via VideosRepo.
//   - Samples N paired keyframes at matched timestamps across both clips.
//   - Calls GPT-4o vision with prompts/vision-verifier.ts.
//   - Parses strict JSON {score, notes, verdict} and returns it.
// Threshold is enforced by the prompt itself (score < 4 → verdict "fail");
// the handler also cross-checks the verdict/score pair and regenerates
// `verdict` if the model's answer is self-inconsistent.
// Retry policy lives in the ORC dispatcher — the handler just reports.

export type VerifyEditInput = z.infer<typeof verifyEditInput>;

export type VerifyEditOutput = {
  verdict: "pass" | "fail";
  score: number; // 1-5 per PRD §E.3.3 — do NOT remap to 0-1.
  notes: string;
};

export const VERIFY_EDIT_MODEL = "gpt-5.4-2026-03-05";
export const VERIFY_EDIT_KEYFRAMES = 4;
export const VERIFY_EDIT_FAIL_THRESHOLD = 4; // score < 4 → fail.

export type VerifyFramePair = {
  t_s: number;
  original: Buffer;
  edited: Buffer;
};

export type VerifyEditDeps = {
  repo?: VideosRepo;
  /** Resolve mask preview URL from mask_id. Optional — MASK-4+ will ship one. */
  resolveMaskPreviewUrl?: (mask_id: string) => Promise<string | undefined>;
  /** Sample N paired keyframes from the parent + edited playback URLs. */
  samplePairedFrames?: (
    parent_url: string,
    edited_url: string,
    n: number,
  ) => Promise<VerifyFramePair[]>;
  /** GPT-4o vision call; must surface `vision_api_failed` on any error. */
  callVision?: (
    prompt: string,
    frames: VerifyFramePair[],
  ) => Promise<VerifyEditOutput>;
};

export async function verifyEdit(
  raw: unknown,
  deps: VerifyEditDeps = {},
): Promise<VerifyEditOutput> {
  const input = verifyEditInput.parse(raw);
  const repo = deps.repo ?? defaultVideosRepo();
  const samplePairedFrames = deps.samplePairedFrames ?? defaultSamplePairedFrames;
  const callVision = deps.callVision ?? defaultCallVision;

  const [parent, edited] = await Promise.all([
    repo.getById(input.parent_video_id),
    repo.getById(input.edited_video_id),
  ]);
  const [parentUrl, editedUrl] = await Promise.all([
    repo.getPlaybackUrl(parent),
    repo.getPlaybackUrl(edited),
  ]);

  const maskPreviewUrl = input.mask_id
    ? await (deps.resolveMaskPreviewUrl?.(input.mask_id) ?? Promise.resolve(undefined))
    : undefined;

  const frames = await samplePairedFrames(parentUrl, editedUrl, VERIFY_EDIT_KEYFRAMES);
  if (frames.length === 0) {
    throw new IntelError("ffmpeg_failed", "keyframe sampler returned 0 pairs");
  }

  const prompt = visionVerifierPrompt({
    instruction: input.instruction,
    mask_preview_url: maskPreviewUrl,
  });
  const result = await callVision(prompt, frames);
  return reconcileVerdict(result);
}

// The prompt instructs the model to set verdict="pass" when score >= 4. Defend
// against models that don't — in production we only trust score and derive
// verdict ourselves.
export function reconcileVerdict(result: VerifyEditOutput): VerifyEditOutput {
  const derived: "pass" | "fail" =
    result.score >= VERIFY_EDIT_FAIL_THRESHOLD ? "pass" : "fail";
  return { ...result, verdict: derived };
}

async function defaultSamplePairedFrames(
  parent_url: string,
  edited_url: string,
  n: number,
): Promise<VerifyFramePair[]> {
  const [parentDur, editedDur] = await Promise.all([
    probeDurationSeconds(parent_url),
    probeDurationSeconds(edited_url),
  ]);
  if (!Number.isFinite(parentDur) || parentDur <= 0) {
    throw new IntelError("ffmpeg_failed", `parent duration invalid: ${parentDur}`);
  }
  if (!Number.isFinite(editedDur) || editedDur <= 0) {
    throw new IntelError("ffmpeg_failed", `edited duration invalid: ${editedDur}`);
  }
  const shared = Math.min(parentDur, editedDur);
  const timestamps = Array.from({ length: n }, (_, i) => ((i + 0.5) / n) * shared);
  const pairs: VerifyFramePair[] = [];
  for (const t_s of timestamps) {
    const [original, edited] = await Promise.all([
      sampleFrameAt(parent_url, t_s),
      sampleFrameAt(edited_url, t_s),
    ]);
    pairs.push({ t_s, original, edited });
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
    | { type: "image_url"; image_url: { url: string; detail: "low" | "high" | "auto" } };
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
    throw new IntelError("vision_api_failed", `gpt-4o verifier call failed: ${msg}`);
  }

  const text = resp.choices[0]?.message?.content?.trim();
  if (!text) {
    throw new IntelError("vision_api_failed", "vision API returned empty content");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new IntelError(
      "vision_api_failed",
      `vision API returned non-JSON: ${text.slice(0, 200)}`,
    );
  }
  return parseVerifierResponse(parsed);
}

// Exported so unit tests can exercise JSON validation independently.
export function parseVerifierResponse(raw: unknown): VerifyEditOutput {
  if (!raw || typeof raw !== "object") {
    throw new IntelError("vision_api_failed", "verifier returned non-object JSON");
  }
  const obj = raw as Record<string, unknown>;
  const scoreRaw = obj.score;
  const score =
    typeof scoreRaw === "number"
      ? Math.round(scoreRaw)
      : typeof scoreRaw === "string"
        ? Math.round(Number.parseFloat(scoreRaw))
        : NaN;
  if (!Number.isFinite(score) || score < 1 || score > 5) {
    throw new IntelError(
      "vision_api_failed",
      `verifier score out of 1-5 range: ${String(scoreRaw)}`,
    );
  }
  const notes = typeof obj.notes === "string" ? obj.notes : "";
  const verdictRaw = typeof obj.verdict === "string" ? obj.verdict.toLowerCase() : "";
  const verdict: "pass" | "fail" =
    verdictRaw === "pass" || verdictRaw === "fail"
      ? (verdictRaw as "pass" | "fail")
      : score >= VERIFY_EDIT_FAIL_THRESHOLD
        ? "pass"
        : "fail";
  return { verdict, score, notes };
}

export type { VideoRow };
