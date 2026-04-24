import { describe, it, expect, vi } from "vitest";

import { buildTrackingTrajectory, smoothTrajectory } from "./tracking";

describe("buildTrackingTrajectory", () => {
  it("samples `sampleCount` keyframes and computes xPct from pixel bboxes", async () => {
    const ground = vi.fn(async (_url: string, _text: string, t: number) => ({
      bbox: { x1: t * 100, y1: 0, x2: t * 100 + 200, y2: 400 },
      confidence: 1,
      frameWidthPx: 1920,
    }));
    const traj = await buildTrackingTrajectory(
      "mem://parent",
      "person",
      4,
      { ground },
      { sampleCount: 4 },
    );
    expect(ground).toHaveBeenCalledTimes(4);
    expect(traj).toHaveLength(4);
    for (const kf of traj) {
      expect(kf.xPct).toBeGreaterThanOrEqual(0);
      expect(kf.xPct).toBeLessThanOrEqual(1);
    }
  });

  it("drops keyframes where detection missed", async () => {
    const ground = vi.fn(async (_url: string, _text: string, t: number) => {
      if (t < 2) return { bbox: null, confidence: 0, frameWidthPx: 1920 };
      return {
        bbox: { x1: 800, y1: 0, x2: 1200, y2: 400 },
        confidence: 1,
        frameWidthPx: 1920,
      };
    });
    const traj = await buildTrackingTrajectory(
      "mem://parent",
      "person",
      4,
      { ground },
      { sampleCount: 5 },
    );
    expect(traj.length).toBeLessThan(5);
    expect(traj.every((kf) => kf.t >= 2)).toBe(true);
  });

  it("returns empty array when every keyframe misses", async () => {
    const ground = vi.fn(async () => ({
      bbox: null,
      confidence: 0,
      frameWidthPx: 1920,
    }));
    const traj = await buildTrackingTrajectory(
      "mem://parent",
      "person",
      3,
      { ground },
    );
    expect(traj).toEqual([]);
  });

  it("treats bbox values in [0,1] as normalised when frameWidthPx is null", async () => {
    const ground = vi.fn(async () => ({
      bbox: { x1: 0.3, y1: 0.1, x2: 0.7, y2: 0.9 },
      confidence: 1,
      frameWidthPx: null,
    }));
    const traj = await buildTrackingTrajectory(
      "mem://parent",
      "person",
      2,
      { ground },
      { sampleCount: 2 },
    );
    expect(traj).toHaveLength(2);
    expect(traj[0].xPct).toBeCloseTo(0.5, 4); // (0.3 + 0.7) / 2
  });

  it("clamps sampleCount into [2, 12]", async () => {
    const ground = vi.fn(async () => ({
      bbox: { x1: 0.4, y1: 0.1, x2: 0.6, y2: 0.9 },
      confidence: 1,
      frameWidthPx: null,
    }));
    await buildTrackingTrajectory("mem://", "x", 1, { ground }, { sampleCount: 1 });
    expect(ground).toHaveBeenCalledTimes(2);
    ground.mockClear();
    await buildTrackingTrajectory("mem://", "x", 1, { ground }, { sampleCount: 99 });
    expect(ground).toHaveBeenCalledTimes(12);
  });
});

describe("smoothTrajectory", () => {
  it("returns input unchanged when window <= 1", () => {
    const kfs = [{ t: 0, xPct: 0.2 }, { t: 1, xPct: 0.8 }];
    expect(smoothTrajectory(kfs, 1)).toEqual(kfs);
  });
  it("averages xPct across the window", () => {
    const kfs = [
      { t: 0, xPct: 0.1 },
      { t: 1, xPct: 0.5 },
      { t: 2, xPct: 0.9 },
    ];
    const smoothed = smoothTrajectory(kfs, 3);
    expect(smoothed[1].xPct).toBeCloseTo(0.5, 5);
    expect(smoothed[0].xPct).toBeCloseTo(0.3, 5); // (0.1 + 0.5) / 2
    expect(smoothed[2].xPct).toBeCloseTo(0.7, 5); // (0.5 + 0.9) / 2
  });
});
