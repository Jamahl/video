// KARD-3 — Anchor frame selection (PRD §5 Stage 4).
//
// Pick the single best frame inside a shot to feed Flux Kontext as the
// keyframe edit anchor. "Best" = brightest and sharpest — a good anchor
// gives Flux a well-lit, low-blur surface to reason about, which lifts
// anchor-edit reliability and in turn makes VACE propagation cleaner.
//
// Pipeline per frame candidate:
//   1. Sample N timestamps evenly through [start_s, end_s].
//   2. Run ffmpeg signalstats + blurdetect to measure (YAVG, blur).
//   3. Normalise each metric across the candidate set.
//   4. Score = W_LUMA * luma_norm + W_SHARP * (1 - blur_norm).
//
// Frame-0 fallback kicks in when the metric spread is below
// NOISE_EPSILON — the ranking is meaningless on flat / short / uniform
// clips, so we'd rather default to frame 0 (matches §5 Stage 4).

import "server-only";

import { spawn } from "node:child_process";

import { IntelError } from "@/lib/repo/videos";

export type FrameMetric = {
  t_s: number;
  /** Mean luminance (Y plane, 0-255). */
  luminance: number;
  /**
   * ffmpeg blurdetect filter output — higher = more blur.
   * Typically 0-10 for real content; values above ~3 flag motion-blur.
   */
  blur: number;
};

export type AnchorReason =
  | "best_lit"
  | "fallback_frame_0_single"
  | "fallback_frame_0_noisy"
  | "fallback_frame_0_on_error";

export type AnchorFrameResult = {
  t_s: number;
  frame_index: number;
  score: number;
  reason: AnchorReason;
  candidates: Array<FrameMetric & { score: number }>;
};

export type SelectAnchorFrameInput = {
  url: string;
  /** Start of the window to search. Defaults to 0. */
  start_s?: number;
  /** End of the window to search. Required — anchor search is scoped. */
  end_s: number;
  /** Candidate count — 6 is a good default (1 per ~800ms on short clips). */
  candidate_count?: number;
};

export type SelectAnchorFrameDeps = {
  /**
   * Measure `{luminance, blur}` for each timestamp. Default implementation
   * shells out to ffmpeg signalstats + blurdetect filters.
   */
  measureFrames?: (url: string, timestamps: number[]) => Promise<FrameMetric[]>;
};

export const DEFAULT_CANDIDATE_COUNT = 6;
/**
 * Noise gates on the raw metric ranges. If both luminance spread and
 * blur spread across candidates fall below these thresholds, the
 * ranking is indistinguishable from noise and we fall back to frame 0.
 *   - luma: 8 (≈3% of 0-255 range) — perceptually indistinguishable frames
 *   - blur: 0.3 on ffmpeg blurdetect — below this, frames are interchangeable
 */
export const LUMA_NOISE_RANGE = 8;
export const BLUR_NOISE_RANGE = 0.3;
export const W_LUMA = 0.6;
export const W_SHARP = 0.4;

export async function selectAnchorFrame(
  input: SelectAnchorFrameInput,
  deps: SelectAnchorFrameDeps = {},
): Promise<AnchorFrameResult> {
  const start = Math.max(0, input.start_s ?? 0);
  const end = input.end_s;
  if (!Number.isFinite(end) || end <= start) {
    throw new IntelError(
      "ffmpeg_failed",
      `selectAnchorFrame: invalid window [${start}, ${end}]`,
    );
  }

  const n = Math.max(1, Math.min(16, input.candidate_count ?? DEFAULT_CANDIDATE_COUNT));
  const timestamps = sampleTimestamps(start, end, n);

  // Degenerate short window: frame 0 (of the window) is the only choice.
  if (timestamps.length <= 1) {
    return {
      t_s: timestamps[0] ?? start,
      frame_index: 0,
      score: 0,
      reason: "fallback_frame_0_single",
      candidates: [],
    };
  }

  const measure = deps.measureFrames ?? defaultMeasureFrames;
  let metrics: FrameMetric[];
  try {
    metrics = await measure(input.url, timestamps);
  } catch {
    // Metric-collection failed — fall back to frame 0 rather than aborting
    // the whole pipeline. Caller's job stream still succeeds.
    return {
      t_s: timestamps[0],
      frame_index: 0,
      score: 0,
      reason: "fallback_frame_0_on_error",
      candidates: [],
    };
  }

  if (metrics.length !== timestamps.length) {
    throw new IntelError(
      "ffmpeg_failed",
      `anchor metrics length mismatch: got ${metrics.length}, expected ${timestamps.length}`,
    );
  }

  const scored = scoreCandidates(metrics);

  // Noise fallback — both raw metric ranges sit inside the noise band, so
  // the normalised score ordering is meaningless.
  if (isMetricsNoisy(metrics)) {
    return {
      t_s: timestamps[0],
      frame_index: 0,
      score: scored[0]?.score ?? 0,
      reason: "fallback_frame_0_noisy",
      candidates: scored,
    };
  }

  const best = scored[scored.length - 1];
  // Recover the original index so callers can tell where in the window the
  // anchor came from.
  const frame_index = timestamps.indexOf(best.t_s);
  return {
    t_s: best.t_s,
    frame_index: frame_index === -1 ? 0 : frame_index,
    score: best.score,
    reason: "best_lit",
    candidates: scored,
  };
}

/**
 * Rank candidates by the standard score. Returned array is sorted
 * ascending — last element is the best.
 */
export function scoreCandidates(
  metrics: FrameMetric[],
): Array<FrameMetric & { score: number }> {
  if (metrics.length === 0) return [];

  const lumas = metrics.map((m) => m.luminance);
  const blurs = metrics.map((m) => m.blur);
  const lumaMin = Math.min(...lumas);
  const lumaMax = Math.max(...lumas);
  const blurMin = Math.min(...blurs);
  const blurMax = Math.max(...blurs);

  const lumaRange = lumaMax - lumaMin;
  const blurRange = blurMax - blurMin;

  const scored = metrics.map((m) => {
    const lumaNorm = lumaRange > 0 ? (m.luminance - lumaMin) / lumaRange : 0;
    const blurNorm = blurRange > 0 ? (m.blur - blurMin) / blurRange : 0;
    const sharpNorm = 1 - blurNorm;
    const score = W_LUMA * lumaNorm + W_SHARP * sharpNorm;
    return { ...m, score };
  });
  scored.sort((a, b) => a.score - b.score);
  return scored;
}

export function isMetricsNoisy(metrics: FrameMetric[]): boolean {
  if (metrics.length === 0) return true;
  const lumas = metrics.map((m) => m.luminance);
  const blurs = metrics.map((m) => m.blur);
  const lumaRange = Math.max(...lumas) - Math.min(...lumas);
  const blurRange = Math.max(...blurs) - Math.min(...blurs);
  return lumaRange < LUMA_NOISE_RANGE && blurRange < BLUR_NOISE_RANGE;
}

export function sampleTimestamps(
  start_s: number,
  end_s: number,
  n: number,
): number[] {
  if (n <= 1) return [start_s];
  const span = end_s - start_s;
  // Evenly spaced interior points — avoid the exact boundaries where
  // shot-detection cuts tend to land on transition frames.
  return Array.from(
    { length: n },
    (_, i) => start_s + ((i + 0.5) / n) * span,
  );
}

// ----- default ffmpeg measurement -------------------------------------------

async function defaultMeasureFrames(
  url: string,
  timestamps: number[],
): Promise<FrameMetric[]> {
  const out: FrameMetric[] = [];
  for (const t of timestamps) {
    out.push(await measureOneFrame(url, t));
  }
  return out;
}

/**
 * Single-frame ffmpeg run:
 *   -ss t -i url -frames:v 1
 *   -vf "signalstats,blurdetect,metadata=mode=print"
 *   -f null -
 *
 * Stderr yields lines like `lavfi.signalstats.YAVG=123.45` and
 * `lavfi.blur=1.234`. We parse both.
 */
async function measureOneFrame(url: string, t: number): Promise<FrameMetric> {
  const stderr = await runFfmpegForStderr("ffmpeg", [
    "-hide_banner",
    "-nostdin",
    "-ss",
    t.toFixed(3),
    "-i",
    url,
    "-frames:v",
    "1",
    "-vf",
    "signalstats,blurdetect,metadata=mode=print",
    "-f",
    "null",
    "-",
  ]);
  const luminance = parseMetadata(stderr, "lavfi.signalstats.YAVG") ?? Number.NaN;
  const blur = parseMetadata(stderr, "lavfi.blur") ?? Number.NaN;
  if (!Number.isFinite(luminance) || !Number.isFinite(blur)) {
    throw new IntelError(
      "ffmpeg_failed",
      `anchor metrics parse failed at t=${t.toFixed(3)}: luma=${luminance} blur=${blur}`,
    );
  }
  return { t_s: t, luminance, blur };
}

export function parseMetadata(stderr: string, key: string): number | null {
  // Lines look like: "[Parsed_metadata_2 @ 0x…] lavfi.blur=1.234"
  const rx = new RegExp(`${escapeRegExp(key)}\\s*=\\s*([-0-9.eE+]+)`);
  const m = stderr.match(rx);
  if (!m) return null;
  const n = Number.parseFloat(m[1]);
  return Number.isFinite(n) ? n : null;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function runFfmpegForStderr(bin: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const proc = spawn(bin, args, { stdio: ["ignore", "pipe", "pipe"] });
    let stderr = "";
    proc.stderr.on("data", (c) => (stderr += c.toString()));
    proc.on("error", (err) =>
      reject(new IntelError("ffmpeg_failed", `${bin} spawn failed: ${err.message}`)),
    );
    proc.on("close", (code) => {
      // ffmpeg with -f null and metadata filters exits 0 on success.
      if (code === 0) resolve(stderr);
      else
        reject(
          new IntelError(
            "ffmpeg_failed",
            `${bin} exited ${code}: ${stderr.trim().split("\n").slice(-5).join(" | ")}`,
          ),
        );
    });
  });
}
