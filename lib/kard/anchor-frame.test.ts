import { describe, expect, it, vi } from "vitest";

import { IntelError } from "@/lib/repo/videos";

import {
  BLUR_NOISE_RANGE,
  LUMA_NOISE_RANGE,
  isMetricsNoisy,
  parseMetadata,
  sampleTimestamps,
  scoreCandidates,
  selectAnchorFrame,
  type FrameMetric,
} from "./anchor-frame";

function metric(t_s: number, luminance: number, blur: number): FrameMetric {
  return { t_s, luminance, blur };
}

describe("sampleTimestamps", () => {
  it("evenly spaces n points inside [start, end] avoiding boundaries", () => {
    const ts = sampleTimestamps(0, 10, 5);
    expect(ts).toHaveLength(5);
    expect(ts[0]).toBeCloseTo(1, 3);
    expect(ts.at(-1)).toBeCloseTo(9, 3);
    expect(ts[0]).toBeGreaterThan(0);
    expect(ts.at(-1)).toBeLessThan(10);
  });

  it("returns just the start on n<=1", () => {
    expect(sampleTimestamps(3, 7, 1)).toEqual([3]);
  });
});

describe("parseMetadata", () => {
  it("extracts the numeric value for a key", () => {
    const stderr =
      "[Parsed_metadata_2 @ 0xdeadbeef] lavfi.signalstats.YAVG=128.75\n" +
      "[Parsed_metadata_3 @ 0xcafebabe] lavfi.blur=2.345\n";
    expect(parseMetadata(stderr, "lavfi.signalstats.YAVG")).toBeCloseTo(128.75);
    expect(parseMetadata(stderr, "lavfi.blur")).toBeCloseTo(2.345);
  });

  it("returns null for missing keys", () => {
    expect(parseMetadata("no such key", "lavfi.blur")).toBeNull();
  });

  it("handles scientific notation", () => {
    expect(parseMetadata("lavfi.blur=1.2e-3", "lavfi.blur")).toBeCloseTo(0.0012);
  });
});

describe("scoreCandidates", () => {
  it("ranks the best-lit + sharpest frame highest", () => {
    const scored = scoreCandidates([
      metric(0, 40, 5), // dim + blurry
      metric(1, 120, 1), // bright + sharp  ← winner
      metric(2, 80, 3),
    ]);
    expect(scored.at(-1)!.t_s).toBe(1);
    expect(scored[0].t_s).toBe(0);
  });

  it("produces equal scores when all metrics match", () => {
    const scored = scoreCandidates([
      metric(0, 100, 2),
      metric(1, 100, 2),
      metric(2, 100, 2),
    ]);
    expect(scored.every((s) => s.score === scored[0].score)).toBe(true);
  });

  it("short-circuits on empty input", () => {
    expect(scoreCandidates([])).toEqual([]);
  });
});

describe("selectAnchorFrame — 5-clip gate", () => {
  /**
   * Each row describes a synthetic clip. `metrics` is the stubbed
   * (luminance, blur) pair the ffmpeg fake will return for each of the
   * 5 evenly-sampled candidates. `expected_frame_index` is what the
   * algorithm should pick. Indexes 0-4 correspond to the ¼, ½, … points
   * of the window per `sampleTimestamps(0, 10, 5)`.
   */
  const CLIPS: Array<{
    name: string;
    metrics: Array<[number, number]>; // [luminance, blur]
    expected_frame_index: number;
    expected_reason: "best_lit" | "fallback_frame_0_noisy";
  }> = [
    {
      name: "clip 1: last frame is brightest and sharpest",
      metrics: [
        [40, 4],
        [60, 3],
        [80, 3],
        [110, 2],
        [150, 1],
      ],
      expected_frame_index: 4,
      expected_reason: "best_lit",
    },
    {
      name: "clip 2: middle frame wins on sharpness tiebreak",
      metrics: [
        [120, 5],
        [120, 4],
        [120, 0.5],
        [120, 4.5],
        [120, 5],
      ],
      expected_frame_index: 2,
      expected_reason: "best_lit",
    },
    {
      name: "clip 3: frame 0 is brightest, wins end-to-end",
      metrics: [
        [180, 1],
        [90, 3],
        [70, 4],
        [60, 5],
        [50, 6],
      ],
      expected_frame_index: 0,
      expected_reason: "best_lit",
    },
    {
      name: "clip 4: uniform metrics → noise fallback to frame 0",
      metrics: [
        [100, 2],
        [100, 2],
        [100, 2],
        [100, 2],
        [100, 2],
      ],
      expected_frame_index: 0,
      expected_reason: "fallback_frame_0_noisy",
    },
    {
      name: "clip 5: second frame dominates both axes",
      metrics: [
        [55, 6],
        [170, 0.5],
        [60, 5],
        [65, 4],
        [50, 7],
      ],
      expected_frame_index: 1,
      expected_reason: "best_lit",
    },
  ];

  for (const clip of CLIPS) {
    it(clip.name, async () => {
      const measureFrames = vi.fn(async (_url: string, timestamps: number[]) => {
        expect(timestamps).toHaveLength(clip.metrics.length);
        return timestamps.map((t, i) => ({
          t_s: t,
          luminance: clip.metrics[i][0],
          blur: clip.metrics[i][1],
        }));
      });

      const out = await selectAnchorFrame(
        { url: "https://cdn/clip.mp4", end_s: 10, candidate_count: 5 },
        { measureFrames },
      );

      expect(out.frame_index).toBe(clip.expected_frame_index);
      expect(out.reason).toBe(clip.expected_reason);
      expect(measureFrames).toHaveBeenCalledTimes(1);
    });
  }
});

describe("selectAnchorFrame — edge cases", () => {
  it("rejects a zero- or negative-span window", async () => {
    await expect(
      selectAnchorFrame({ url: "x", end_s: 0 }),
    ).rejects.toThrow(IntelError);
    await expect(
      selectAnchorFrame({ url: "x", start_s: 5, end_s: 2 }),
    ).rejects.toThrow(IntelError);
  });

  it("fallback_frame_0_on_error when measurement fails", async () => {
    const out = await selectAnchorFrame(
      { url: "x", end_s: 10, candidate_count: 5 },
      {
        measureFrames: async () => {
          throw new Error("ffmpeg died");
        },
      },
    );
    expect(out.reason).toBe("fallback_frame_0_on_error");
    expect(out.frame_index).toBe(0);
  });

  it("throws when the measurement result has the wrong length", async () => {
    const measureFrames = vi.fn(async () => [
      { t_s: 0, luminance: 100, blur: 1 },
    ]);
    await expect(
      selectAnchorFrame(
        { url: "x", end_s: 10, candidate_count: 5 },
        { measureFrames },
      ),
    ).rejects.toMatchObject({
      name: "IntelError",
      code: "ffmpeg_failed",
    });
  });

  it("takes the noise fallback when both raw ranges sit under the thresholds", async () => {
    const measureFrames = async (_url: string, timestamps: number[]) =>
      timestamps.map((t, i) => ({
        t_s: t,
        // Luma spread of (LUMA_NOISE_RANGE - 1) < 8 → inside noise band.
        luminance: 100 + (i / (timestamps.length - 1)) * (LUMA_NOISE_RANGE - 1),
        // Blur spread of (BLUR_NOISE_RANGE - 0.05) → inside noise band.
        blur: 2 + (i / (timestamps.length - 1)) * (BLUR_NOISE_RANGE - 0.05),
      }));

    const out = await selectAnchorFrame(
      { url: "x", end_s: 10, candidate_count: 5 },
      { measureFrames },
    );
    expect(out.reason).toBe("fallback_frame_0_noisy");
  });

  it("trusts the ranking when luma spread alone exceeds the threshold", async () => {
    const measureFrames = async (_url: string, timestamps: number[]) =>
      timestamps.map((t, i) => ({
        t_s: t,
        luminance: 100 + i * (LUMA_NOISE_RANGE + 2), // big luma spread
        blur: 2, // flat blur
      }));
    const out = await selectAnchorFrame(
      { url: "x", end_s: 10, candidate_count: 5 },
      { measureFrames },
    );
    expect(out.reason).toBe("best_lit");
    expect(out.frame_index).toBe(4); // brightest = last
  });
});

describe("isMetricsNoisy", () => {
  it("returns true when both ranges sit inside the noise band", () => {
    expect(
      isMetricsNoisy([
        { t_s: 0, luminance: 100, blur: 2 },
        { t_s: 1, luminance: 102, blur: 2.1 },
        { t_s: 2, luminance: 101, blur: 2.05 },
      ]),
    ).toBe(true);
  });

  it("returns false when luma range exceeds the threshold", () => {
    expect(
      isMetricsNoisy([
        { t_s: 0, luminance: 40, blur: 2 },
        { t_s: 1, luminance: 180, blur: 2 },
      ]),
    ).toBe(false);
  });

  it("returns false when blur range exceeds the threshold", () => {
    expect(
      isMetricsNoisy([
        { t_s: 0, luminance: 100, blur: 0.5 },
        { t_s: 1, luminance: 100, blur: 5 },
      ]),
    ).toBe(false);
  });

  it("returns true on empty input", () => {
    expect(isMetricsNoisy([])).toBe(true);
  });
});
