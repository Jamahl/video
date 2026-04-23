// Pinned Replicate model versions used by the GEN track.
//
// Pin every ID explicitly — bumping a version here is a deliberate change that
// should land with its own PR + eval comparison. Query for new IDs via:
//   curl -H "Authorization: Bearer $REPLICATE_API_TOKEN" \
//     https://api.replicate.com/v1/models/<owner>/<name> \
//     | jq '.latest_version.id'
//
// COGS estimates sourced from Replicate pricing pages + PRD §16. These are
// order-of-magnitude only; `cogs_usd` on the `jobs` row is reconciled against
// Replicate billing during EVAL-4.

export type Pricing =
  | {
      // Replicate charges per second of delivered video (Veo, Kling).
      mode: "per_output_second";
      usdPerSecond: number;
    }
  | {
      // Replicate charges per second of GPU wall-clock (Wan on L40S, etc.).
      // `budgetSeconds` is the upper bound we use for pre-flight cost guard.
      mode: "per_predict_second";
      usdPerSecond: number;
      budgetSeconds: number;
    };

export type ReplicateModelPin = {
  name: string;
  owner: string;
  slug: `${string}/${string}`;
  version: string;
  pricing: Pricing;
  maxDurationS: number;
  supportsReferenceImage: boolean;
  supportsAspectRatio: boolean;
};

export const WAN_22_T2V_FAST: ReplicateModelPin = {
  name: "Wan 2.2 T2V Fast (14B distilled, 480p)",
  owner: "wan-video",
  slug: "wan-video/wan-2.2-t2v-fast",
  version: "c483b1f7b892065bc58ebadb6381abf557f6b1f517d2ff0febb3fb635cf49b4d",
  pricing: { mode: "per_predict_second", usdPerSecond: 0.004, budgetSeconds: 120 },
  maxDurationS: 12,
  supportsReferenceImage: false,
  supportsAspectRatio: true,
};

export const WAN_22_I2V_FAST: ReplicateModelPin = {
  name: "Wan 2.2 I2V Fast (image-conditioned)",
  owner: "wan-video",
  slug: "wan-video/wan-2.2-i2v-fast",
  version: "4eaf2b01d3bf70d8a2e00b219efeb7cb415855ad18b7dacdc4cae664a73a6eea",
  pricing: { mode: "per_predict_second", usdPerSecond: 0.004, budgetSeconds: 120 },
  maxDurationS: 12,
  supportsReferenceImage: true,
  supportsAspectRatio: false, // derived from the input image
};

export const KLING_V21: ReplicateModelPin = {
  name: "Kling v2.1 (standard, 720p)",
  owner: "kwaivgi",
  slug: "kwaivgi/kling-v2.1",
  version: "daad218feb714b03e2a1ac445986aebb9d05243cd00da2af17be2e4049f48f69",
  pricing: { mode: "per_output_second", usdPerSecond: 0.14 }, // ~$0.70 / 5 s
  maxDurationS: 10,
  supportsReferenceImage: true, // Kling requires a start_image
  supportsAspectRatio: false,
};

export const VEO_3_FAST: ReplicateModelPin = {
  name: "Google Veo 3 Fast",
  owner: "google",
  slug: "google/veo-3-fast",
  version: "368d4063e21ecf73746b8e6d27989837d97ba07b5eca43a4e5488c852e10c2ec",
  pricing: { mode: "per_output_second", usdPerSecond: 0.4 }, // ~$3.20 / 8 s
  maxDurationS: 8,
  supportsReferenceImage: true,
  supportsAspectRatio: true,
};

// Projected COGS for the pre-flight cost guard (upper bound — we refuse to
// even dispatch if this exceeds the per-video ceiling).
export function projectedCostUsd(pin: ReplicateModelPin, duration_s: number): number {
  if (pin.pricing.mode === "per_output_second") {
    return pin.pricing.usdPerSecond * duration_s;
  }
  return pin.pricing.usdPerSecond * pin.pricing.budgetSeconds;
}

// Actual COGS once the prediction finishes. For per-output pricing the cost
// is flat; for per-predict pricing we bill against Replicate `predict_time`.
export function actualCostUsd(
  pin: ReplicateModelPin,
  args: { duration_s: number; predict_time_s: number },
): number {
  if (pin.pricing.mode === "per_output_second") {
    return pin.pricing.usdPerSecond * args.duration_s;
  }
  return pin.pricing.usdPerSecond * args.predict_time_s;
}

export const MODEL_PINS = {
  "wan-2.2": WAN_22_T2V_FAST,
  "wan-2.2-i2v": WAN_22_I2V_FAST,
  "kling-2.1": KLING_V21,
  "veo-3": VEO_3_FAST,
} as const;

export type PinnedModelKey = keyof typeof MODEL_PINS;
