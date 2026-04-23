// LoRA trainer pinned model references (LORA-1).
// The Replicate version hash ISOLATES us from upstream breaking changes. Update
// deliberately when we know a new version is compatible with Flux Kontext
// (KARD-4 keyframe editor) and record the change in docs/eval/lora-latency.md.

// Trainer: ostris/flux-dev-lora-trainer. Produces a Flux LoRA that Flux Kontext
// consumes for subject-identity lock during keyframe edits.
export const LORA_TRAINER_OWNER = "ostris";
export const LORA_TRAINER_NAME = "flux-dev-lora-trainer";
export const LORA_TRAINER_VERSION =
  "e440909d3512c31646ee2e0c7d6f6f4923224863a6a10c494606e79fb5844497";

// Target LoRA format. flux-dev LoRA runs against flux.1-dev backbones and
// layered on Flux Kontext for keyframe edits. Do not repoint without KARD sign-off.
export const LORA_TARGET = "flux-dev" as const;

// Training defaults — ostris trainer accepts these. Overridable per call.
export const DEFAULT_TRIGGER_WORD = "SUBJECT";
export const DEFAULT_TRAINING_STEPS = 1000;
export const DEFAULT_KEYFRAME_COUNT = 16;
export const DEFAULT_LEARNING_RATE = 0.0004;
export const DEFAULT_LORA_RANK = 16;

// Polling cadence when waiting on a Replicate training. Conservative so we
// don't hammer the Replicate API; fine-grained progress comes via webhooks
// once we wire them up (LORA-2+).
export const POLL_INTERVAL_MS = 4_000;
export const POLL_TIMEOUT_MS = 10 * 60_000; // 10 min hard ceiling

// Latency budget check (PRD Appendix B Q1). If median > this, LORA-2 must
// recommend deferral and KARD must skip the stage.
export const LATENCY_BUDGET_SECONDS = 60;
