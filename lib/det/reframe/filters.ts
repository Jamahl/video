// Filter builders for DET-10. Exposed so unit tests can pin the exact string
// that lands in the ffmpeg arg vector.

import { targetDims, targetRatio, type AspectRatio } from "./dims";

/**
 * Center-crop + scale to the canonical target dimensions. Uses min() so the
 * same expression handles both "source wider than target" (crop width) and
 * "source taller than target" (crop height). setsar=1 strips non-square
 * pixel aspects so downstream encoders emit a clean mp4.
 */
export function buildCenterCropFilter(target: AspectRatio): string {
  const t = fmt(targetRatio(target));
  const { w, h } = targetDims(target);
  return [
    `crop='min(iw\\,ih*${t})':'min(ih\\,iw/${t})'`,
    `scale=${w}:${h}`,
    "setsar=1",
  ].join(",");
}

/**
 * Scale-to-fit + pad. Preserves the entire source frame and letterboxes /
 * pillarboxes with black where needed.
 */
export function buildPadFilter(target: AspectRatio): string {
  const { w, h } = targetDims(target);
  return [
    `scale=${w}:${h}:force_original_aspect_ratio=decrease`,
    `pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2`,
    "setsar=1",
  ].join(",");
}

export type TrajectoryKeyframe = {
  /** Anchor time in seconds. */
  t: number;
  /** Subject x-centroid expressed as a fraction of source width, 0..1. */
  xPct: number;
};

/**
 * Build a tracking-reframe filter graph: a crop whose horizontal position
 * follows the subject across `keyframes`, plus a scale to target dims.
 *
 * Only horizontal pan is modelled — the prototype's most common
 * tracking-reframe case is repurposing a 16:9 shot to 9:16 where the
 * subject moves left-right but rarely top-bottom. Vertical follow can be
 * added without a contract change.
 *
 * The pan x-expression is piecewise-linear across the supplied keyframes.
 * It multiplies the fractional xPct by ffmpeg's `iw` at render time, then
 * subtracts half the crop width so the subject ends up centered in the
 * output frame. Clamped to [0, iw-out_w] so we never crop past the edges.
 */
export function buildTrackingCropFilter(
  target: AspectRatio,
  keyframes: TrajectoryKeyframe[],
): string {
  if (keyframes.length === 0) {
    throw new Error("buildTrackingCropFilter: keyframes[] empty");
  }
  const t = fmt(targetRatio(target));
  const { w, h } = targetDims(target);
  // Crop width in source pixels: min(iw, ih*t). Then recenter on the
  // trajectory centroid.
  const cropW = `min(iw\\,ih*${t})`;
  const xExpr = xExpression(keyframes, cropW);
  const yExpr = `(ih-min(ih\\,iw/${t}))/2`;
  return [
    `crop=${cropW}:'min(ih\\,iw/${t})':'${xExpr}':'${yExpr}'`,
    `scale=${w}:${h}`,
    "setsar=1",
  ].join(",");
}

function xExpression(keyframes: TrajectoryKeyframe[], cropWExpr: string): string {
  // Sort + dedupe by time so the piecewise expression is monotonic.
  const sorted = [...keyframes].sort((a, b) => a.t - b.t);
  const uniq: TrajectoryKeyframe[] = [];
  for (const kf of sorted) {
    const last = uniq.at(-1);
    if (!last || kf.t > last.t) uniq.push(kf);
  }
  // Centroid at time t, expressed as iw*xPct (pixels). Clamp into [0, iw-cropW].
  // Pieces: before first kf → first.xPct, after last kf → last.xPct, between
  // each pair → linear interpolation.
  const pieces: string[] = [];
  for (let i = 0; i < uniq.length - 1; i++) {
    const a = uniq[i];
    const b = uniq[i + 1];
    const dt = b.t - a.t;
    if (dt <= 0) continue;
    const interp = `(${fmt(a.xPct)}+(${fmt(b.xPct)}-${fmt(a.xPct)})*(t-${fmt(a.t)})/${fmt(dt)})`;
    pieces.push(
      `if(between(t\\,${fmt(a.t)}\\,${fmt(b.t)})\\,${interp}`,
    );
  }
  // innermost fallback: clamp to first (t before first) or last (t after last).
  let inner = fmt(uniq.at(-1)!.xPct);
  for (const p of [...pieces].reverse()) inner = `${p}\\,${inner})`;
  // Multiply centroid fraction by iw, then subtract half the crop width.
  const centroidPx = `(${inner})*iw`;
  return `max(0\\,min(iw-${cropWExpr}\\,${centroidPx}-${cropWExpr}/2))`;
}

function fmt(n: number): string {
  return Number.parseFloat(n.toFixed(6)).toString();
}
