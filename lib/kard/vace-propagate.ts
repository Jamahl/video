// KARD-5 — Wan 2.2 VACE propagation (PRD §5 Stage 5).
//
// Propagates the Flux Kontext anchor edit across the full clip using
// Wan VACE as a first-frame-conditioned v2v. Three reliability tricks
// stacked per §5:
//
//   - Mask-guided CFG rescaling — higher classifier-free guidance
//     inside the mask (force the edit), lower outside (kill bleed).
//     We plumb two scales via `guidance_scale_inside_mask` /
//     `guidance_scale_outside_mask`; if the Replicate model signature
//     only accepts a single `guidance_scale`, the wrapper collapses
//     to the inside value and logs the downgrade.
//
//   - FreeInit correlated noise — reduces flicker at zero training
//     cost. Opt-in via `enable_freeinit`; iterations default to 3 per
//     the paper.
//
//   - RF-Edit inversion — closed-form rectified-flow inversion for
//     Wan. Opt-in via `use_rf_edit`; community forks expose this as a
//     boolean. Left off by default until the SPIKE-2 notebook lands.
//
// This wrapper is deliberately thin — no verifier, no retries. KARD-7
// composes verify / retry on top so the long-job stage stream sees
// verify as its own step.

import "server-only";

import { coerceOutputUrl } from "@/lib/mask/rvm";
import { replicate } from "@/lib/clients/replicate";
import { log } from "@/lib/log";
import { KARD_REPLICATE_MODELS, kardModelId } from "./versions";

export type PropagateVaceInput = {
  /** Source video URL (signed or public). */
  sourceVideoUrl: string;
  /** Per-frame mask video URL (soft matte from MASK-4). */
  maskVideoUrl: string;
  /** The Flux-edited anchor frame, used as first-frame conditioning. */
  editedAnchorImageUrl: string;
  /** The free-form instruction that produced the anchor edit. */
  instruction: string;
  /** Optional depth map (insert / bg_replace modes). */
  depthVideoUrl?: string;
  /** Seed for reproducibility. */
  seed?: number;
  /** Per-stage trick toggles. Defaults in KARD_VACE_DEFAULTS below. */
  options?: Partial<VaceOptions>;
};

export type VaceOptions = {
  /** Inference steps. Wan default is ~30; more steps = sharper, slower. */
  num_inference_steps: number;
  /** CFG inside the masked region. Higher = force the edit harder. */
  guidance_scale_inside_mask: number;
  /** CFG outside the mask. Lower = stop prompt leakage onto background. */
  guidance_scale_outside_mask: number;
  /** FreeInit correlated-noise flicker suppression. */
  enable_freeinit: boolean;
  freeinit_iterations: number;
  /** RF-Edit inversion — flow-matching-aware inversion for Wan. */
  use_rf_edit: boolean;
};

export const KARD_VACE_DEFAULTS: VaceOptions = {
  num_inference_steps: 30,
  guidance_scale_inside_mask: 9,
  guidance_scale_outside_mask: 2,
  enable_freeinit: true,
  freeinit_iterations: 3,
  use_rf_edit: false,
};

export type PropagateVaceResult = {
  /** Replicate CDN URL for the propagated video. ~24 h TTL. */
  videoUrl: string;
  modelRef: string;
  modelVersion: string;
  /** Options actually sent to the model (after defaults merge). */
  options: VaceOptions;
  seed: number;
};

export class VaceError extends Error {
  readonly code:
    | "vace_api_failed"
    | "vace_empty_output"
    | "vace_invalid_input";
  constructor(
    code: VaceError["code"],
    message: string,
    readonly cause?: unknown,
  ) {
    super(message);
    this.code = code;
    this.name = "VaceError";
  }
}

export type PropagateVaceDeps = {
  /** Override the Replicate call in tests. */
  runModel?: (ref: string, opts: { input: object }) => Promise<unknown>;
};

export async function propagateVace(
  input: PropagateVaceInput,
  deps: PropagateVaceDeps = {},
): Promise<PropagateVaceResult> {
  validateInput(input);
  const options: VaceOptions = { ...KARD_VACE_DEFAULTS, ...input.options };
  const seed = input.seed ?? 1;
  const runModel = deps.runModel ?? defaultRunModel;
  const ref = kardModelId("wanVace");

  const payload = buildVacePayload(input, options, seed);

  let raw: unknown;
  try {
    raw = await runModel(ref, { input: payload });
  } catch (err) {
    throw new VaceError("vace_api_failed", "replicate.run failed", err);
  }

  const videoUrl = coerceOutputUrl(raw);
  if (!videoUrl) {
    throw new VaceError("vace_empty_output", "replicate returned no video url");
  }

  log.info(
    {
      sourceVideoUrl: input.sourceVideoUrl,
      maskVideoUrl: input.maskVideoUrl,
      seed,
      cfg_inside: options.guidance_scale_inside_mask,
      cfg_outside: options.guidance_scale_outside_mask,
      freeinit: options.enable_freeinit,
      rf_edit: options.use_rf_edit,
      hasDepth: Boolean(input.depthVideoUrl),
    },
    "vace: propagation complete",
  );

  return {
    videoUrl,
    modelRef: ref,
    modelVersion: KARD_REPLICATE_MODELS.wanVace.version,
    options,
    seed,
  };
}

export function buildVacePayload(
  input: PropagateVaceInput,
  options: VaceOptions,
  seed: number,
): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    video: input.sourceVideoUrl,
    mask_video: input.maskVideoUrl,
    first_frame: input.editedAnchorImageUrl,
    prompt: input.instruction,
    seed,
    num_inference_steps: options.num_inference_steps,
    guidance_scale: options.guidance_scale_inside_mask, // fallback for single-scale forks
    guidance_scale_inside_mask: options.guidance_scale_inside_mask,
    guidance_scale_outside_mask: options.guidance_scale_outside_mask,
  };
  if (options.enable_freeinit) {
    payload.enable_freeinit = true;
    payload.freeinit_iterations = options.freeinit_iterations;
  }
  if (options.use_rf_edit) {
    payload.use_rf_edit = true;
  }
  if (input.depthVideoUrl) {
    payload.depth_video = input.depthVideoUrl;
  }
  return payload;
}

function validateInput(input: PropagateVaceInput): void {
  if (!input.sourceVideoUrl) {
    throw new VaceError("vace_invalid_input", "sourceVideoUrl required");
  }
  if (!input.maskVideoUrl) {
    throw new VaceError("vace_invalid_input", "maskVideoUrl required");
  }
  if (!input.editedAnchorImageUrl) {
    throw new VaceError(
      "vace_invalid_input",
      "editedAnchorImageUrl required",
    );
  }
  if (!input.instruction?.trim()) {
    throw new VaceError("vace_invalid_input", "instruction required");
  }
}

async function defaultRunModel(
  ref: string,
  opts: { input: object },
): Promise<unknown> {
  return replicate().run(ref as `${string}/${string}:${string}`, opts);
}
