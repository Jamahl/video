import { describe, expect, it, vi } from "vitest";

import type { FrameDiffResult } from "@/lib/ver/frame-diff";

import {
  IDENTIFY_BAD_RANGES_DEFAULTS,
  TargetedResampleError,
  decideResampleAction,
  identifyBadRanges,
  mergeOverlappingRanges,
  targetedResample,
  type BadRange,
  type TargetedResampleDeps,
  type TargetedResampleInput,
} from "./targeted-resample";

function diff(frames: Array<[t_s: number, ssim: number]>): FrameDiffResult {
  const entries = frames.map(([t_s, ssim]) => ({
    t_s,
    ssim,
    diff_score: 1 - ssim,
  }));
  const mean_ssim = entries.reduce((a, f) => a + f.ssim, 0) / (entries.length || 1);
  const mean_diff = 1 - mean_ssim;
  return { frames: entries, mean_ssim, mean_diff };
}

describe("identifyBadRanges", () => {
  it("empty input returns no ranges", () => {
    expect(identifyBadRanges(diff([]))).toEqual([]);
  });

  it("all-good frames return no ranges", () => {
    const res = identifyBadRanges(
      diff([
        [0, 0.97],
        [0.5, 0.95],
        [1.0, 0.98],
      ]),
    );
    expect(res).toEqual([]);
  });

  it("single flagged frame below min_run_length is ignored", () => {
    const res = identifyBadRanges(diff([[0, 0.4]]), { min_run_length: 2 });
    expect(res).toEqual([]);
  });

  it("identifies a run of consecutive flagged frames with padding", () => {
    const res = identifyBadRanges(
      diff([
        [0, 0.95],
        [1, 0.5], // bad
        [1.25, 0.4], // bad
        [1.5, 0.45], // bad
        [2, 0.95],
      ]),
      { ssim_threshold: 0.8, min_run_length: 2, padding_s: 0.2 },
    );
    expect(res).toHaveLength(1);
    expect(res[0]).toMatchObject({
      start_s: 0.8, // 1 - 0.2
      end_s: 1.7, // 1.5 + 0.2
      worst_ssim: 0.4,
      frame_count: 3,
    });
  });

  it("clamps range padding to [0, clip_duration_s]", () => {
    const res = identifyBadRanges(
      diff([
        [0, 0.3],
        [0.1, 0.3],
        [3, 0.95], // good frame splits runs
        [5.9, 0.3],
        [6.0, 0.3],
      ]),
      {
        ssim_threshold: 0.8,
        min_run_length: 2,
        padding_s: 0.5,
        clip_duration_s: 6.0,
      },
    );
    expect(res).toHaveLength(2);
    expect(res[0].start_s).toBe(0); // clamped on left
    expect(res.at(-1)?.end_s).toBe(6.0); // clamped on right
  });

  it("emits multiple non-overlapping ranges", () => {
    const res = identifyBadRanges(
      diff([
        [0, 0.5],
        [0.2, 0.4], // run 1
        [0.4, 0.95], // good
        [2, 0.5],
        [2.2, 0.4], // run 2
      ]),
      { ssim_threshold: 0.8, min_run_length: 2, padding_s: 0 },
    );
    expect(res).toHaveLength(2);
    expect(res[0].start_s).toBe(0);
    expect(res[0].end_s).toBeCloseTo(0.2);
    expect(res[1].start_s).toBe(2);
    expect(res[1].end_s).toBeCloseTo(2.2);
  });

  it("merges ranges whose padding overlaps", () => {
    const res = identifyBadRanges(
      diff([
        [0.9, 0.4],
        [1.0, 0.4], // run 1
        [1.4, 0.4],
        [1.5, 0.4], // run 2, distance 0.4 from run 1
      ]),
      // padding 0.5 each side → run 1 ends at 1.5, run 2 starts at 0.9 → merge
      { ssim_threshold: 0.8, min_run_length: 2, padding_s: 0.5 },
    );
    expect(res).toHaveLength(1);
    expect(res[0].start_s).toBeCloseTo(0.4);
    expect(res[0].end_s).toBeCloseTo(2.0);
    expect(res[0].frame_count).toBe(4);
  });

  it("honours a custom ssim_threshold", () => {
    const frames = diff([
      [0, 0.85],
      [0.5, 0.88],
      [1.0, 0.84],
    ]);
    // Default 0.8 passes everything.
    expect(identifyBadRanges(frames)).toEqual([]);
    // Strict 0.9 flags them all.
    const strict = identifyBadRanges(frames, {
      ssim_threshold: 0.9,
      min_run_length: 2,
      padding_s: 0,
    });
    expect(strict).toHaveLength(1);
    expect(strict[0].frame_count).toBe(3);
  });

  it("defaults are sane and documented", () => {
    expect(IDENTIFY_BAD_RANGES_DEFAULTS).toEqual({
      ssim_threshold: 0.8,
      min_run_length: 2,
      padding_s: 0.33,
    });
  });
});

describe("mergeOverlappingRanges", () => {
  it("preserves disjoint ranges", () => {
    const ranges: BadRange[] = [
      { start_s: 0, end_s: 1, worst_ssim: 0.5, frame_count: 2 },
      { start_s: 3, end_s: 4, worst_ssim: 0.4, frame_count: 2 },
    ];
    expect(mergeOverlappingRanges(ranges)).toEqual(ranges);
  });

  it("merges touching ranges", () => {
    const out = mergeOverlappingRanges([
      { start_s: 0, end_s: 1, worst_ssim: 0.5, frame_count: 2 },
      { start_s: 1, end_s: 2, worst_ssim: 0.3, frame_count: 3 },
    ]);
    expect(out).toEqual([
      { start_s: 0, end_s: 2, worst_ssim: 0.3, frame_count: 5 },
    ]);
  });

  it("keeps the minimum worst_ssim across a merge", () => {
    const [merged] = mergeOverlappingRanges([
      { start_s: 0, end_s: 2, worst_ssim: 0.7, frame_count: 2 },
      { start_s: 1, end_s: 3, worst_ssim: 0.2, frame_count: 2 },
    ]);
    expect(merged.worst_ssim).toBe(0.2);
  });
});

describe("decideResampleAction", () => {
  it("declines with no_bad_ranges on empty input", () => {
    expect(decideResampleAction([], 10)).toEqual({
      action: "full_reroll",
      reason: "no_bad_ranges",
    });
  });

  it("declines with coverage_too_high when ranges span > max_fraction", () => {
    const ranges: BadRange[] = [
      { start_s: 0, end_s: 7, worst_ssim: 0.5, frame_count: 10 },
    ];
    expect(decideResampleAction(ranges, 10, { max_fraction: 0.5 })).toEqual({
      action: "full_reroll",
      reason: "coverage_too_high",
    });
  });

  it("emits resample when coverage is below threshold", () => {
    const ranges: BadRange[] = [
      { start_s: 1, end_s: 2, worst_ssim: 0.5, frame_count: 3 },
    ];
    const out = decideResampleAction(ranges, 10);
    expect(out).toEqual({ action: "resample", ranges });
  });

  it("default max_fraction is 0.5", () => {
    const ranges: BadRange[] = [
      { start_s: 0, end_s: 5.01, worst_ssim: 0.5, frame_count: 3 },
    ];
    expect(decideResampleAction(ranges, 10).action).toBe("full_reroll");
  });
});

// ----- orchestrator --------------------------------------------------------

const BASE_INPUT: TargetedResampleInput = {
  sourceVideoUrl: "https://cdn/src.mp4",
  maskVideoUrl: "https://cdn/mask.mp4",
  propagatedVideoUrl: "https://cdn/prop.mp4",
  editedAnchorImageUrl: "https://cdn/anchor-edited.png",
  instruction: "make the jacket green",
  clip_duration_s: 6,
  seed: 42,
  frameDiff: diff([
    [0, 0.97],
    [1, 0.5],
    [1.25, 0.4],
    [1.5, 0.45],
    [2, 0.95],
    [3, 0.98],
    [4, 0.4],
    [4.25, 0.35], // second bad run
    [5, 0.97],
  ]),
  identifyOptions: { ssim_threshold: 0.8, min_run_length: 2, padding_s: 0 },
};

function makeDeps(): Required<TargetedResampleDeps> {
  return {
    trimSegment: vi.fn(async ({ videoUrl, start_s, end_s, label }) => {
      return `https://scratch/${label}-${start_s.toFixed(2)}-${end_s.toFixed(2)}-${
        videoUrl.split("/").pop()
      }`;
    }),
    runVaceOnSegment: vi.fn(async ({ seed }) => {
      return `https://scratch/vace-seg-seed${seed}.mp4`;
    }),
    splice: vi.fn(async () => "https://scratch/final-splice.mp4"),
  };
}

describe("targetedResample", () => {
  it("identifies ranges → trims → VACE → splices; returns the final URL", async () => {
    const deps = makeDeps();
    const out = await targetedResample(BASE_INPUT, deps);

    expect(out.outputVideoUrl).toBe("https://scratch/final-splice.mp4");
    expect(out.decision.action).toBe("resample");
    expect(out.segments).toHaveLength(2);
    expect(out.segments[0].seed).toBe(42); // baseSeed + 0
    expect(out.segments[1].seed).toBe(43); // baseSeed + 1

    // 2 ranges × (source + mask) = 4 trim calls, no depth.
    expect((deps.trimSegment as ReturnType<typeof vi.fn>).mock.calls).toHaveLength(4);
    expect((deps.runVaceOnSegment as ReturnType<typeof vi.fn>).mock.calls).toHaveLength(2);
    expect((deps.splice as ReturnType<typeof vi.fn>).mock.calls).toHaveLength(1);

    const spliceArgs = (deps.splice as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(spliceArgs.baseVideoUrl).toBe("https://cdn/prop.mp4");
    expect(spliceArgs.replacements).toHaveLength(2);
  });

  it("throws no_op when the decision is full_reroll", async () => {
    const deps = makeDeps();
    const cleanInput: TargetedResampleInput = {
      ...BASE_INPUT,
      frameDiff: diff([
        [0, 0.97],
        [1, 0.95],
        [2, 0.98],
      ]),
    };
    await expect(targetedResample(cleanInput, deps)).rejects.toMatchObject({
      name: "TargetedResampleError",
      code: "no_op",
    });
    // Nothing should have been called.
    expect(deps.trimSegment).not.toHaveBeenCalled();
    expect(deps.runVaceOnSegment).not.toHaveBeenCalled();
    expect(deps.splice).not.toHaveBeenCalled();
  });

  it("passes the depth video through the trim pipeline when provided", async () => {
    const deps = makeDeps();
    await targetedResample(
      { ...BASE_INPUT, depthVideoUrl: "https://cdn/depth.mp4" },
      deps,
    );
    const trimCalls = (deps.trimSegment as ReturnType<typeof vi.fn>).mock.calls;
    // 2 ranges × (src + mask + depth) = 6
    expect(trimCalls).toHaveLength(6);
    const depthCalls = trimCalls.filter((c) => c[0].label.startsWith("depth"));
    expect(depthCalls).toHaveLength(2);
  });

  it("wraps trim failures as trim_failed", async () => {
    const deps = makeDeps();
    (deps.trimSegment as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      new Error("ffmpeg blew up"),
    );
    await expect(targetedResample(BASE_INPUT, deps)).rejects.toMatchObject({
      code: "trim_failed",
    });
  });

  it("wraps VACE failures as vace_failed", async () => {
    const deps = makeDeps();
    (deps.runVaceOnSegment as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      new Error("vace down"),
    );
    await expect(targetedResample(BASE_INPUT, deps)).rejects.toMatchObject({
      code: "vace_failed",
    });
  });

  it("wraps splice failures as splice_failed", async () => {
    const deps = makeDeps();
    (deps.splice as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      new Error("concat died"),
    );
    await expect(targetedResample(BASE_INPUT, deps)).rejects.toMatchObject({
      code: "splice_failed",
    });
  });

  it("missing required inputs raise invalid_input", async () => {
    await expect(
      targetedResample({ ...BASE_INPUT, sourceVideoUrl: "" }, makeDeps()),
    ).rejects.toMatchObject({ code: "invalid_input" });
    await expect(
      targetedResample({ ...BASE_INPUT, clip_duration_s: 0 }, makeDeps()),
    ).rejects.toMatchObject({ code: "invalid_input" });
    await expect(
      targetedResample({ ...BASE_INPUT, instruction: "   " }, makeDeps()),
    ).rejects.toMatchObject({ code: "invalid_input" });
  });

  it("missing trim dep raises invalid_input (no default impl yet)", async () => {
    await expect(
      targetedResample(BASE_INPUT, {
        runVaceOnSegment: vi.fn(),
        splice: vi.fn(),
      }),
    ).rejects.toMatchObject({ code: "invalid_input" });
  });
});

describe("TargetedResampleError", () => {
  it("carries a code and name", () => {
    const e = new TargetedResampleError("trim_failed", "x");
    expect(e.code).toBe("trim_failed");
    expect(e.name).toBe("TargetedResampleError");
  });
});
