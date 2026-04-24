// KARD-12 — Feature flags per stage (PRD §5, ablation support).
//
// Four env-backed flags, default on, toggleable for ablation runs
// (EVAL-2 may flip individual flags to measure their contribution to
// the Week-3 recolor gate). Values stamped into the masking-stage
// payload so every job's stage_logs_json records which variant ran.
//
//   ENABLE_LORA              — parallel subject-LoRA train (LORA-3).
//                              Off = skip the parallel slot entirely.
//   ENABLE_FREEINIT          — VACE correlated-noise flicker suppressor.
//                              Off = drop enable_freeinit from the VACE payload.
//   ENABLE_MASKED_CFG        — Mask-guided CFG rescaling for VACE.
//                              Off = collapse outside-mask guidance to the
//                              inside value (single-scale fallback).
//   ENABLE_TARGETED_RESAMPLE — KARD-8 per-frame resample on DINOv2 drift.
//                              Off = fall straight through on retry.
//
// All flags default true — "default on; can toggle for ablation" per
// the TASKS.md end condition.

import "server-only";

export type KardFlags = {
  enable_lora: boolean;
  enable_freeinit: boolean;
  enable_masked_cfg: boolean;
  enable_targeted_resample: boolean;
};

export const KARD_FLAGS_DEFAULT: KardFlags = {
  enable_lora: true,
  enable_freeinit: true,
  enable_masked_cfg: true,
  enable_targeted_resample: true,
};

const FLAG_KEYS: Array<{ env: string; field: keyof KardFlags }> = [
  { env: "ENABLE_LORA", field: "enable_lora" },
  { env: "ENABLE_FREEINIT", field: "enable_freeinit" },
  { env: "ENABLE_MASKED_CFG", field: "enable_masked_cfg" },
  { env: "ENABLE_TARGETED_RESAMPLE", field: "enable_targeted_resample" },
];

/**
 * Parse a truthy/falsy env-style string. Accepts common spellings so
 * humans setting `.env.local` by hand get what they expect.
 *   truthy: "1", "true", "yes", "on"   (case-insensitive)
 *   falsy:  "0", "false", "no", "off"
 *   anything else (including empty / undefined) → fallback.
 */
export function parseBoolFlag(
  raw: string | undefined,
  fallback: boolean,
): boolean {
  if (raw === undefined || raw === null) return fallback;
  const s = String(raw).trim().toLowerCase();
  if (s === "") return fallback;
  if (["1", "true", "yes", "on"].includes(s)) return true;
  if (["0", "false", "no", "off"].includes(s)) return false;
  return fallback;
}

/**
 * Read flags from process.env (or an injected source for tests).
 * Pure — does not cache. runEditRegion reads once per invocation so
 * per-job ablation toggles take effect without a server restart.
 */
export function readKardFlags(
  source: Record<string, string | undefined> = process.env,
): KardFlags {
  const out = { ...KARD_FLAGS_DEFAULT };
  for (const { env, field } of FLAG_KEYS) {
    out[field] = parseBoolFlag(source[env], KARD_FLAGS_DEFAULT[field]);
  }
  return out;
}
