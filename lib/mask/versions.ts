// Pinned Replicate model versions for the MASK pipeline.
// Any bump requires updating lib/mask/README.md and re-running the Week-2 gate.

export const REPLICATE_MODELS = {
  // Frame extraction (anchor frame picker).
  // Splits video into frames at the requested fps. We request fps=1 by default
  // and pick the frame closest to anchorFrameT.
  videoToFrames: {
    slug: "fofr/video-to-frames",
    version: "ad9374d1b385c86948506b3ad287af9fca23e796685221782d9baa2bc43f14a9",
  },
  // Florence-2 grounding (MASK-1).
  // Task: "Caption to Phrase Grounding" — returns bboxes matching a text phrase.
  florence2: {
    slug: "lucataco/florence-2-large",
    version: "da53547e17d45b9cfb48174b2f18af8b83ca020fa76db62136bf9c6616762595",
  },
  // SAM2 video propagation (MASK-2).
  // Click-based prompts only (no bbox input) — wrapper converts bbox → center click.
  sam2Video: {
    slug: "meta/sam-2-video",
    version: "33432afdfc06a10da6b4018932893d39b0159f838b6d11dd1236dff85cc5ec1d",
  },
  // RobustVideoMatting edge refinement (MASK-3).
  // End-to-end on source video — does not accept a mask input. Output is an
  // alpha-mask video (soft-edged matte, clean hair detail). MASK-4 fuses this
  // with SAM2's binary selection.
  rvm: {
    slug: "arielreplicate/robust_video_matting",
    version: "73d2128a371922d5d1abf0712a1d974be0e4e2358cc1218e4e34714767232bac",
  },
} as const;

export type ReplicateModelId =
  `${(typeof REPLICATE_MODELS)[keyof typeof REPLICATE_MODELS]["slug"]}:${string}`;

export function modelId(
  model: keyof typeof REPLICATE_MODELS,
): ReplicateModelId {
  const m = REPLICATE_MODELS[model];
  return `${m.slug}:${m.version}` as ReplicateModelId;
}
