// Tracking-reframe trajectory builder.
//
// Cited Replicate model: `lucataco/florence-2-large` (version pinned in
// lib/mask/versions.ts). No off-the-shelf community model on Replicate does
// per-frame reframing end-to-end; chaining Florence-2 on N sampled keyframes
// is the simplest approach that leans on the MASK track's existing wrapper
// and delivers a usable subject-follow pan for the prototype's cost budget.
//
// At call time we extract N evenly spaced keyframes, detect the focal
// subject on each, derive a normalised centroid xPct, and smooth. The
// resulting keyframe list feeds buildTrackingCropFilter().

import "server-only";

import { groundText } from "@/lib/mask/florence2";
import type { TrajectoryKeyframe } from "./filters";

export type GroundDetection = {
  /** Absolute-pixel bbox on the anchor frame; null when detection missed. */
  bbox: { x1: number; y1: number; x2: number; y2: number } | null;
  confidence: number;
  /** Frame size in pixels — needed to normalise bbox x → xPct. */
  frameWidthPx: number | null;
};

export type BuildTrajectoryDeps = {
  /** Detection override. Default = MASK's Florence-2 wrapper. */
  ground?: (videoUrl: string, text: string, t: number) => Promise<GroundDetection>;
};

export type BuildTrajectoryOptions = {
  /** How many keyframes to sample across the clip. Default 5. */
  sampleCount?: number;
  /** Simple moving-average window for centroid smoothing. Default 1 (off). */
  smoothingWindow?: number;
};

/**
 * Sample `sampleCount` keyframes across [0, durationS), detect focal_subject
 * on each via Florence-2, return a list of `{t, xPct}` keyframes sorted by
 * time. When every keyframe misses detection, returns an empty list and the
 * caller should fall back to a center crop.
 */
export async function buildTrackingTrajectory(
  videoUrl: string,
  focalSubject: string,
  durationS: number,
  deps: BuildTrajectoryDeps = {},
  opts: BuildTrajectoryOptions = {},
): Promise<TrajectoryKeyframe[]> {
  const ground = deps.ground ?? adaptGround;
  const n = Math.max(2, Math.min(12, opts.sampleCount ?? 5));
  const window = Math.max(1, opts.smoothingWindow ?? 1);

  const times = Array.from({ length: n }, (_, i) =>
    // Evenly spaced interior points — dodges the two edges where motion
    // artefacts and cuts tend to live.
    ((i + 0.5) / n) * durationS,
  );

  const raw: TrajectoryKeyframe[] = [];
  for (const t of times) {
    const det = await ground(videoUrl, focalSubject, t);
    if (!det.bbox || det.confidence <= 0) continue;
    const xPct = bboxXPct(det.bbox, det.frameWidthPx);
    if (xPct === null) continue;
    raw.push({ t, xPct });
  }

  return window > 1 ? smoothTrajectory(raw, window) : raw;
}

/**
 * Moving-average smoother on xPct values. Window = N means each point is
 * averaged with the N-1 nearest neighbours. No-op when N <= 1.
 */
export function smoothTrajectory(
  keyframes: TrajectoryKeyframe[],
  window: number,
): TrajectoryKeyframe[] {
  if (window <= 1 || keyframes.length === 0) return keyframes;
  const r = Math.floor(window / 2);
  return keyframes.map((kf, i) => {
    let sum = 0;
    let count = 0;
    for (let j = Math.max(0, i - r); j <= Math.min(keyframes.length - 1, i + r); j++) {
      sum += keyframes[j].xPct;
      count++;
    }
    return { t: kf.t, xPct: sum / count };
  });
}

function bboxXPct(
  bbox: { x1: number; x2: number },
  widthPx: number | null,
): number | null {
  const cx = (bbox.x1 + bbox.x2) / 2;
  if (typeof widthPx === "number" && widthPx > 0) {
    return clamp01(cx / widthPx);
  }
  // No width → assume Florence-2 returned normalised coords (0..1).
  return clamp01(cx);
}

function clamp01(v: number): number | null {
  if (!Number.isFinite(v)) return null;
  return Math.min(1, Math.max(0, v));
}

async function adaptGround(
  videoUrl: string,
  text: string,
  t: number,
): Promise<GroundDetection> {
  const r = await groundText(videoUrl, text, t);
  const frameWidthPx =
    r.frameSize?.width && Number.isFinite(r.frameSize.width) ? r.frameSize.width : null;
  if (r.confidence <= 0) return { bbox: null, confidence: 0, frameWidthPx };
  return { bbox: r.bbox, confidence: r.confidence, frameWidthPx };
}
