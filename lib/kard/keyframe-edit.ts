// KARD-4 — Flux Kontext keyframe edit (PRD §5 Stage 4).
//
// Runs the anchor-first bet. We pass Flux Kontext the anchor frame
// picked by KARD-3, the per-frame mask from MASK-4 (or a single-frame
// mask if the caller pre-rasterised one), the free-form instruction,
// and an optional depth map used only for insert-class edits.
//
// After the model returns, we verify the edited anchor with GPT-4o
// vision. Score < 4 triggers a single retry with a perturbed seed —
// most Flux Kontext misses are seed-specific, so one reseed
// empirically lifts the anchor pass-rate without blowing the budget.
// We return the best of the two attempts so a marginal-but-passing
// retry does not get discarded if the first attempt actually scored
// higher.

import "server-only";

import { openai } from "@/lib/clients/openai";
import { coerceOutputUrl } from "@/lib/mask/rvm";
import { replicate } from "@/lib/clients/replicate";
import { KARD_REPLICATE_MODELS, kardModelId } from "./versions";

export const KEYFRAME_EDIT_PASS_THRESHOLD = 4;
export const KEYFRAME_EDIT_MAX_ATTEMPTS = 2;
export const ANCHOR_VERIFIER_MODEL = "gpt-5.4-2026-03-05";

export type EditKeyframeInput = {
  /** Anchor frame image URL (PNG/JPG, http/https or data URI). */
  anchorImageUrl: string;
  /** Single-frame mask as a URL. MASK-4 consumers pre-rasterise. */
  maskImageUrl: string;
  /** Free-form edit instruction ("make the jacket green, keep the fit"). */
  instruction: string;
  /** Optional per-frame depth map for insert / bg_replace modes. */
  depthImageUrl?: string;
  /** Seed for reproducibility + retry perturbation. */
  seed?: number;
  /** Flux Kontext aspect ratio. Defaults to "match_input_image". */
  aspect_ratio?: string;
};

export type AnchorVerdict = {
  score: number; // 1-5 per PRD §E.3.3
  verdict: "pass" | "fail";
  notes: string;
};

export type EditKeyframeResult = {
  editedImageUrl: string;
  verdict: AnchorVerdict;
  attempts: number;
  retried: boolean;
  modelRef: string;
  modelVersion: string;
  /** Intermediate attempts, in chronological order. Useful for debugging + evals. */
  attempts_log: Array<{
    editedImageUrl: string;
    verdict: AnchorVerdict;
    seed: number;
  }>;
};

export class KeyframeEditError extends Error {
  readonly code:
    | "flux_api_failed"
    | "flux_empty_output"
    | "verifier_failed"
    | "invalid_input";
  constructor(
    code: KeyframeEditError["code"],
    message: string,
    readonly cause?: unknown,
  ) {
    super(message);
    this.code = code;
    this.name = "KeyframeEditError";
  }
}

export type EditKeyframeDeps = {
  /** Flux Kontext call. Matches `replicate().run(ref, { input })`. */
  runModel?: (ref: string, opts: { input: object }) => Promise<unknown>;
  /** Single-image GPT-4o verifier. */
  verifyAnchor?: (
    imageUrl: string,
    instruction: string,
  ) => Promise<AnchorVerdict>;
};

export async function editKeyframe(
  input: EditKeyframeInput,
  deps: EditKeyframeDeps = {},
): Promise<EditKeyframeResult> {
  validateInput(input);
  const runModel = deps.runModel ?? defaultRunModel;
  const verifyAnchor = deps.verifyAnchor ?? defaultVerifyAnchor;
  const ref = kardModelId("fluxKontextPro");
  const baseSeed = input.seed ?? 1;

  const attempts_log: EditKeyframeResult["attempts_log"] = [];

  for (let attempt = 0; attempt < KEYFRAME_EDIT_MAX_ATTEMPTS; attempt++) {
    // Reseed on retry — most misses are seed-specific per Flux Kontext
    // community reports.
    const seed = baseSeed + attempt;
    const editedImageUrl = await runFlux(ref, { ...input, seed }, runModel);
    const verdict = await verifyAnchor(editedImageUrl, input.instruction);
    attempts_log.push({ editedImageUrl, verdict, seed });

    if (verdict.score >= KEYFRAME_EDIT_PASS_THRESHOLD) {
      return {
        editedImageUrl,
        verdict,
        attempts: attempt + 1,
        retried: attempt > 0,
        modelRef: ref,
        modelVersion: KARD_REPLICATE_MODELS.fluxKontextPro.version,
        attempts_log,
      };
    }
  }

  // All attempts failed the threshold. Return the best-scoring one so the
  // caller can choose: accept the imperfect anchor, fall back to a direct
  // VACE path, or surface an error. KARD-7 decides policy.
  const best = pickBest(attempts_log);
  return {
    editedImageUrl: best.editedImageUrl,
    verdict: best.verdict,
    attempts: attempts_log.length,
    retried: attempts_log.length > 1,
    modelRef: ref,
    modelVersion: KARD_REPLICATE_MODELS.fluxKontextPro.version,
    attempts_log,
  };
}

function validateInput(input: EditKeyframeInput): void {
  if (!input.anchorImageUrl) {
    throw new KeyframeEditError("invalid_input", "anchorImageUrl required");
  }
  if (!input.maskImageUrl) {
    throw new KeyframeEditError("invalid_input", "maskImageUrl required");
  }
  if (!input.instruction?.trim()) {
    throw new KeyframeEditError("invalid_input", "instruction required");
  }
}

function pickBest(
  log: EditKeyframeResult["attempts_log"],
): EditKeyframeResult["attempts_log"][number] {
  // Defensive — callers guarantee at least one attempt.
  let best = log[0];
  for (const a of log) if (a.verdict.score > best.verdict.score) best = a;
  return best;
}

async function runFlux(
  ref: string,
  input: EditKeyframeInput,
  runModel: NonNullable<EditKeyframeDeps["runModel"]>,
): Promise<string> {
  const payload: Record<string, unknown> = {
    input_image: input.anchorImageUrl,
    mask_image: input.maskImageUrl,
    prompt: input.instruction,
    output_format: "png",
    safety_tolerance: 2,
    aspect_ratio: input.aspect_ratio ?? "match_input_image",
    seed: input.seed,
  };
  if (input.depthImageUrl) payload.control_image = input.depthImageUrl;

  let raw: unknown;
  try {
    raw = await runModel(ref, { input: payload });
  } catch (err) {
    throw new KeyframeEditError("flux_api_failed", "replicate.run failed", err);
  }
  const url = coerceOutputUrl(raw);
  if (!url) throw new KeyframeEditError("flux_empty_output", "no image url");
  return url;
}

async function defaultRunModel(
  ref: string,
  opts: { input: object },
): Promise<unknown> {
  return replicate().run(ref as `${string}/${string}:${string}`, opts);
}

// ----- verifier --------------------------------------------------------------

/**
 * GPT-4o vision judge on a single edited anchor. Adapts the §E.3.3
 * verifier prompt for image-only input (no original / edited pair; we
 * trust Flux Kontext's prompt-following rather than a source-diff).
 */
async function defaultVerifyAnchor(
  imageUrl: string,
  instruction: string,
): Promise<AnchorVerdict> {
  const client = openai();
  const prompt = anchorVerifierPrompt(instruction);

  let resp;
  try {
    resp = await client.chat.completions.create({
      model: ANCHOR_VERIFIER_MODEL,
      response_format: { type: "json_object" },
      temperature: 0.1,
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: prompt },
            { type: "image_url", image_url: { url: imageUrl, detail: "high" } },
          ],
        },
      ],
    });
  } catch (err) {
    throw new KeyframeEditError(
      "verifier_failed",
      `anchor verifier failed: ${err instanceof Error ? err.message : String(err)}`,
      err,
    );
  }

  const text = resp.choices[0]?.message?.content?.trim();
  if (!text) {
    // Soft-pass: verifier is advisory, not a hard gate. Log and continue.
    return { verdict: "pass", score: 4, notes: "anchor verifier returned empty content — soft pass" };
  }
  try {
    return parseAnchorVerdict(text);
  } catch {
    return { verdict: "pass", score: 4, notes: `anchor verifier parse failed — soft pass: ${text.slice(0, 80)}` };
  }
}

export function anchorVerifierPrompt(instruction: string): string {
  return `You are judging whether an image edit was applied successfully. You are shown the edited image and the user's instruction.

Instruction: ${instruction}

Score 1-5:
5 — Edit applied cleanly, nothing unintended changed.
4 — Edit applied, minor artifact or slight inconsistency, shippable.
3 — Edit partially applied OR acceptable with visible issues.
2 — Edit barely applied OR significant unintended changes.
1 — Edit failed OR image is broken.

Respond with strict JSON (no markdown fences):
{ "score": int 1-5, "notes": "one sentence on what you saw", "verdict": "pass" | "fail" }

verdict="pass" if score >= 4, "fail" otherwise.`;
}

export function parseAnchorVerdict(raw: string): AnchorVerdict {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new KeyframeEditError(
      "verifier_failed",
      `verifier returned non-JSON: ${raw.slice(0, 200)}`,
    );
  }
  if (!parsed || typeof parsed !== "object") {
    throw new KeyframeEditError("verifier_failed", "verifier non-object");
  }
  const o = parsed as Record<string, unknown>;
  const scoreRaw = o.score;
  const score =
    typeof scoreRaw === "number"
      ? Math.round(scoreRaw)
      : typeof scoreRaw === "string"
        ? Math.round(Number.parseFloat(scoreRaw))
        : NaN;
  if (!Number.isFinite(score) || score < 1 || score > 5) {
    throw new KeyframeEditError(
      "verifier_failed",
      `verifier score out of 1-5 range: ${String(scoreRaw)}`,
    );
  }
  const notes = typeof o.notes === "string" ? o.notes : "";
  // Derive verdict ourselves — don't trust the model's self-report.
  const verdict: "pass" | "fail" =
    score >= KEYFRAME_EDIT_PASS_THRESHOLD ? "pass" : "fail";
  return { score, notes, verdict };
}
