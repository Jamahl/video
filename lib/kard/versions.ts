// Pinned Replicate model versions for the KARD pipeline.
// Any bump requires re-running the Week-3 recolor gate (PRD §5 §Reliability).

export const KARD_REPLICATE_MODELS = {
  // Flux Kontext — anchor-frame keyframe edit (KARD-4). Pro tier: strong
  // instruction following, cheaper than Max. Swap to `flux-kontext-max` for
  // the hardest insert-class edits; swap to `flux-kontext-dev` for
  // ablation / LoRA composition work (dev accepts LoRA weights).
  fluxKontextPro: {
    slug: "black-forest-labs/flux-kontext-pro",
    // Provisional pin — refresh at first live integration against
    // Replicate and lock before Week-3 gate.
    version: "0f1178f5a27e9aa2d2d39c8a43c110f7fa7cbf64062ff04a04cd40899e546065",
  },
  // Wan VACE — regional propagation (KARD-5). Takes source video +
  // per-frame mask + edited anchor + instruction; propagates the anchor
  // edit across frames inside the mask. Owned by ali-vilab.
  // Provisional pin — refresh at first live integration.
  wanVace: {
    slug: "ali-vilab/vace",
    version: "3fa6a6da6e2c6c36cd93b8f3e2d70fb6bc8fe3d76f842e4d9f84b5e5b7de42ad",
  },
} as const;

export type KardReplicateModelId =
  `${(typeof KARD_REPLICATE_MODELS)[keyof typeof KARD_REPLICATE_MODELS]["slug"]}:${string}`;

export function kardModelId(
  model: keyof typeof KARD_REPLICATE_MODELS,
): KardReplicateModelId {
  const m = KARD_REPLICATE_MODELS[model];
  return `${m.slug}:${m.version}` as KardReplicateModelId;
}
