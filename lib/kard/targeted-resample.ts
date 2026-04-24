// KARD-8 — Targeted resampling (PRD §5 Stage 9).
//
// When VACE propagation partially fails, the industry-standard move
// is to re-roll the entire clip. That's expensive and usually
// destroys the 90% of frames that were already fine. Stage 9's bet
// is that most failures are LOCAL — a 10-frame flicker at t≈2 s, a
// single frame where Wan inherits a hallucination — so we:
//
//   1. Run VER-2 frame-diff across source × propagated.
//   2. Identify BAD RANGES = consecutive frames whose SSIM drops
//      below a threshold.
//   3. Re-run VACE only on those ranges, using surrounding good
//      frames as temporal conditioning.
//   4. Splice the resampled windows back into the propagated clip.
//
// The heavy ffmpeg + Replicate work is isolated behind dep-injected
// hooks so the range-identification + planner logic is unit-tested
// without hitting real services. EVAL-2 validates the end-to-end
// score-lift target (≥0.5 on 5 partial-failure clips vs re-roll).
//
// This module is gated by `flags.enable_targeted_resample`. When off,
// edit-region.ts falls straight through to full-reseed retry — the
// existing KARD-7 behaviour.

import "server-only";

import type { FrameDiffResult } from "@/lib/ver/frame-diff";

export type BadRange = {
  /** Inclusive start timestamp (seconds). */
  start_s: number;
  /** Exclusive end timestamp (seconds). */
  end_s: number;
  /** Worst-frame SSIM inside the range. Lower = worse. */
  worst_ssim: number;
  /** Number of source frame-diff samples that triggered this range. */
  frame_count: number;
};

export type IdentifyBadRangesOptions = {
  /** SSIM floor — frames below this are flagged. Default 0.80. */
  ssim_threshold?: number;
  /**
   * Minimum number of consecutive flagged sample points required to
   * emit a range. Default 2 — single-frame dips are too noisy to
   * justify a VACE re-run.
   */
  min_run_length?: number;
  /**
   * Pad each range by this many seconds on each side so VACE has
   * neighbouring GOOD frames as temporal conditioning. Default 0.33 s
   * (≈8 frames at 24 fps).
   */
  padding_s?: number;
  /** Clip boundaries — ranges are clamped into [0, clip_duration_s]. */
  clip_duration_s?: number;
};

export const IDENTIFY_BAD_RANGES_DEFAULTS: Required<
  Omit<IdentifyBadRangesOptions, "clip_duration_s">
> = {
  ssim_threshold: 0.8,
  min_run_length: 2,
  padding_s: 0.33,
};

/**
 * Walk the per-frame VER-2 samples. Each sample below `ssim_threshold`
 * is a flagged point; runs of `min_run_length` or more consecutive
 * flagged points become a BAD RANGE. Each range expands by `padding_s`
 * on both sides for temporal conditioning and clamps to clip duration
 * when provided. Adjacent padded ranges that overlap merge into one.
 */
export function identifyBadRanges(
  diff: FrameDiffResult,
  opts: IdentifyBadRangesOptions = {},
): BadRange[] {
  const threshold = opts.ssim_threshold ?? IDENTIFY_BAD_RANGES_DEFAULTS.ssim_threshold;
  const minRun = opts.min_run_length ?? IDENTIFY_BAD_RANGES_DEFAULTS.min_run_length;
  const pad = opts.padding_s ?? IDENTIFY_BAD_RANGES_DEFAULTS.padding_s;
  const clipEnd = opts.clip_duration_s;

  if (diff.frames.length === 0) return [];

  const sorted = [...diff.frames].sort((a, b) => a.t_s - b.t_s);
  const runs: { frames: typeof sorted }[] = [];
  let current: { frames: typeof sorted } | null = null;

  for (const f of sorted) {
    if (f.ssim < threshold) {
      if (!current) {
        current = { frames: [] };
        runs.push(current);
      }
      current.frames.push(f);
    } else {
      current = null;
    }
  }

  const raw: BadRange[] = runs
    .filter((r) => r.frames.length >= minRun)
    .map((r) => {
      const start = Math.max(0, r.frames[0].t_s - pad);
      const endRaw = r.frames[r.frames.length - 1].t_s + pad;
      const end = clipEnd !== undefined ? Math.min(clipEnd, endRaw) : endRaw;
      const worst = r.frames.reduce(
        (acc, f) => Math.min(acc, f.ssim),
        Infinity,
      );
      return {
        start_s: start,
        end_s: end,
        worst_ssim: worst,
        frame_count: r.frames.length,
      };
    });

  return mergeOverlappingRanges(raw);
}

export function mergeOverlappingRanges(ranges: BadRange[]): BadRange[] {
  if (ranges.length <= 1) return ranges;
  const sorted = [...ranges].sort((a, b) => a.start_s - b.start_s);
  const merged: BadRange[] = [sorted[0]];
  for (let i = 1; i < sorted.length; i++) {
    const prev = merged[merged.length - 1];
    const cur = sorted[i];
    if (cur.start_s <= prev.end_s) {
      merged[merged.length - 1] = {
        start_s: prev.start_s,
        end_s: Math.max(prev.end_s, cur.end_s),
        worst_ssim: Math.min(prev.worst_ssim, cur.worst_ssim),
        frame_count: prev.frame_count + cur.frame_count,
      };
    } else {
      merged.push(cur);
    }
  }
  return merged;
}

/**
 * Decide whether targeted resample is worth running vs a full re-roll.
 * Heuristics:
 *   - zero bad ranges → no-op
 *   - combined bad-range coverage > `max_fraction` of the clip → full re-roll
 *     (the "local failure" bet doesn't hold for this clip)
 *   - otherwise → resample the flagged ranges
 */
export type ResampleDecision =
  | { action: "resample"; ranges: BadRange[] }
  | { action: "full_reroll"; reason: "coverage_too_high" | "no_bad_ranges" };

export function decideResampleAction(
  ranges: BadRange[],
  clip_duration_s: number,
  opts: { max_fraction?: number } = {},
): ResampleDecision {
  if (ranges.length === 0) {
    return { action: "full_reroll", reason: "no_bad_ranges" };
  }
  const maxFraction = opts.max_fraction ?? 0.5;
  const covered = ranges.reduce((a, r) => a + (r.end_s - r.start_s), 0);
  if (clip_duration_s > 0 && covered / clip_duration_s > maxFraction) {
    return { action: "full_reroll", reason: "coverage_too_high" };
  }
  return { action: "resample", ranges };
}

// ---- Orchestrator ----------------------------------------------------------

export type TargetedResampleInput = {
  sourceVideoUrl: string;
  maskVideoUrl: string;
  /** The first-pass VACE output we're patching. */
  propagatedVideoUrl: string;
  /** Flux-edited anchor frame — same one used in the first VACE pass. */
  editedAnchorImageUrl: string;
  instruction: string;
  clip_duration_s: number;
  /** VER-2 frame-diff between source and propagated inside the mask. */
  frameDiff: FrameDiffResult;
  /** VACE seed — reuse the first-pass seed for continuity across good frames. */
  seed: number;
  /** Depth video URL (insert / bg_replace only). */
  depthVideoUrl?: string;
  identifyOptions?: IdentifyBadRangesOptions;
  decideOptions?: { max_fraction?: number };
};

export type ResampledSegment = {
  range: BadRange;
  videoUrl: string;
  seed: number;
};

export type TargetedResampleResult = {
  /** Final splice output URL / local path. */
  outputVideoUrl: string;
  decision: ResampleDecision;
  segments: ResampledSegment[];
};

export class TargetedResampleError extends Error {
  readonly code:
    | "no_op"
    | "trim_failed"
    | "vace_failed"
    | "splice_failed"
    | "invalid_input";
  constructor(
    code: TargetedResampleError["code"],
    message: string,
    readonly cause?: unknown,
  ) {
    super(message);
    this.code = code;
    this.name = "TargetedResampleError";
  }
}

export type TargetedResampleDeps = {
  /**
   * Trim a time window [start_s, end_s] from a video URL and return a
   * URL (or signed storage URL) that VACE can ingest. Implementations
   * typically upload to a scratch bucket and sign.
   */
  trimSegment?: (args: {
    videoUrl: string;
    start_s: number;
    end_s: number;
    label: string;
  }) => Promise<string>;
  /**
   * Run VACE on a trimmed segment. Same shape as `propagateVace` but
   * accepting the trimmed URLs directly to keep the DI boundary thin.
   */
  runVaceOnSegment?: (args: {
    sourceSegmentUrl: string;
    maskSegmentUrl: string;
    editedAnchorImageUrl: string;
    instruction: string;
    seed: number;
    depthSegmentUrl?: string;
  }) => Promise<string>;
  /**
   * Splice resampled segments back into the propagated clip. Returns
   * the final composite URL / path.
   */
  splice?: (args: {
    baseVideoUrl: string;
    replacements: Array<{
      start_s: number;
      end_s: number;
      videoUrl: string;
    }>;
  }) => Promise<string>;
};

export async function targetedResample(
  input: TargetedResampleInput,
  deps: TargetedResampleDeps = {},
): Promise<TargetedResampleResult> {
  validateInput(input);

  const ranges = identifyBadRanges(input.frameDiff, {
    ...input.identifyOptions,
    clip_duration_s: input.clip_duration_s,
  });
  const decision = decideResampleAction(
    ranges,
    input.clip_duration_s,
    input.decideOptions,
  );

  if (decision.action === "full_reroll") {
    throw new TargetedResampleError(
      "no_op",
      `targeted resample declined: ${decision.reason}`,
    );
  }

  const trim = deps.trimSegment ?? requireDep("trimSegment");
  const runVace = deps.runVaceOnSegment ?? requireDep("runVaceOnSegment");
  const splice = deps.splice ?? requireDep("splice");

  const segments: ResampledSegment[] = [];
  for (let i = 0; i < decision.ranges.length; i++) {
    const range = decision.ranges[i];
    let srcSeg: string;
    let maskSeg: string;
    let depthSeg: string | undefined;
    try {
      srcSeg = await trim({
        videoUrl: input.sourceVideoUrl,
        start_s: range.start_s,
        end_s: range.end_s,
        label: `src-${i}`,
      });
      maskSeg = await trim({
        videoUrl: input.maskVideoUrl,
        start_s: range.start_s,
        end_s: range.end_s,
        label: `mask-${i}`,
      });
      if (input.depthVideoUrl) {
        depthSeg = await trim({
          videoUrl: input.depthVideoUrl,
          start_s: range.start_s,
          end_s: range.end_s,
          label: `depth-${i}`,
        });
      }
    } catch (err) {
      throw new TargetedResampleError(
        "trim_failed",
        `range ${i} trim failed: ${err instanceof Error ? err.message : String(err)}`,
        err,
      );
    }

    // Use a distinct seed per range so an unlucky first-pass seed
    // doesn't poison every resample. Keeping the first-pass seed for
    // the 0th range preserves temporal continuity with good frames.
    const segmentSeed = input.seed + i;
    let segmentUrl: string;
    try {
      segmentUrl = await runVace({
        sourceSegmentUrl: srcSeg,
        maskSegmentUrl: maskSeg,
        editedAnchorImageUrl: input.editedAnchorImageUrl,
        instruction: input.instruction,
        seed: segmentSeed,
        depthSegmentUrl: depthSeg,
      });
    } catch (err) {
      throw new TargetedResampleError(
        "vace_failed",
        `range ${i} VACE failed: ${err instanceof Error ? err.message : String(err)}`,
        err,
      );
    }
    segments.push({ range, videoUrl: segmentUrl, seed: segmentSeed });
  }

  let outputVideoUrl: string;
  try {
    outputVideoUrl = await splice({
      baseVideoUrl: input.propagatedVideoUrl,
      replacements: segments.map((s) => ({
        start_s: s.range.start_s,
        end_s: s.range.end_s,
        videoUrl: s.videoUrl,
      })),
    });
  } catch (err) {
    throw new TargetedResampleError(
      "splice_failed",
      err instanceof Error ? err.message : String(err),
      err,
    );
  }

  return { outputVideoUrl, decision, segments };
}

function requireDep(name: string): never {
  throw new TargetedResampleError(
    "invalid_input",
    `dep ${name} required — targeted resample has no default impl yet`,
  );
}

function validateInput(input: TargetedResampleInput): void {
  if (!input.sourceVideoUrl) {
    throw new TargetedResampleError(
      "invalid_input",
      "sourceVideoUrl required",
    );
  }
  if (!input.maskVideoUrl) {
    throw new TargetedResampleError("invalid_input", "maskVideoUrl required");
  }
  if (!input.propagatedVideoUrl) {
    throw new TargetedResampleError(
      "invalid_input",
      "propagatedVideoUrl required",
    );
  }
  if (!input.editedAnchorImageUrl) {
    throw new TargetedResampleError(
      "invalid_input",
      "editedAnchorImageUrl required",
    );
  }
  if (!input.instruction?.trim()) {
    throw new TargetedResampleError("invalid_input", "instruction required");
  }
  if (!Number.isFinite(input.clip_duration_s) || input.clip_duration_s <= 0) {
    throw new TargetedResampleError(
      "invalid_input",
      `clip_duration_s must be > 0 (got ${input.clip_duration_s})`,
    );
  }
}
