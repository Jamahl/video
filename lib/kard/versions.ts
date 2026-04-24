// Pinned Replicate model versions for the KARD pipeline.
// Any bump requires re-running the Week-3 recolor gate (PRD §5 §Reliability).

export const KARD_REPLICATE_MODELS = {
  // Flux Kontext — anchor-frame keyframe edit (KARD-4). Pro tier: strong
  // instruction following, cheaper than Max. Swap to `flux-kontext-max` for
  // the hardest insert-class edits; swap to `flux-kontext-dev` for
  // ablation / LoRA composition work (dev accepts LoRA weights).
  fluxKontextPro: {
    slug: "black-forest-labs/flux-kontext-pro",
    version: "897a70f5a7dbd8a0611413b3b98cf417b45f266bd595c571a22947619d9ae462",
  },
  // MVP pragmatic swap: Replicate has no regional-propagation VACE deployment,
  // so we use wan-video/wan-2.7-videoedit (prompt-only v2v). Mask / anchor
  // / CFG plumbing is ignored by this model — edit is global.
  wanVace: {
    slug: "wan-video/wan-2.7-videoedit",
    version: "e1825a94300a0a887079a54c2e27b26a6e03184a031f03d989829ed5ec9145b3",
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
