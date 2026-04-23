import { describe, expect, it } from "vitest";

import { type DepthFrame, fitGroundPlane } from "./ground-plane";

// ----- synthetic depth-map generators -----------------------------------

function makeFrame(width: number, height: number, fn: (x: number, y: number) => number): DepthFrame {
  const data = new Float32Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      data[y * width + x] = fn(x, y);
    }
  }
  return { width, height, data };
}

function verticalGradient(width: number, height: number, slope: number, base = 1): DepthFrame {
  // Depth grows with y (further ground toward the bottom of the image = larger value).
  return makeFrame(width, height, (_x, y) => base + slope * y);
}

function horizontalGradient(width: number, height: number, slope: number): DepthFrame {
  return makeFrame(width, height, (x) => 1 + slope * x);
}

function uniformDepth(width: number, height: number, value: number): DepthFrame {
  return makeFrame(width, height, () => value);
}

// ----- tests ------------------------------------------------------------

describe("fitGroundPlane", () => {
  it("recovers a purely vertical depth gradient (classic forward-facing camera)", () => {
    const frame = verticalGradient(160, 120, 0.5, 1);
    const res = fitGroundPlane([frame]);

    // For d = 0.5*y + 1 the LS fit should land at a ≈ 0, b ≈ 0.5, c ≈ 1.
    expect(res.plane.a).toBeCloseTo(0, 5);
    expect(res.plane.b).toBeCloseTo(0.5, 5);
    expect(res.plane.c).toBeCloseTo(1, 5);

    // Normal: (−a, −b, 1) / ||·|| = (0, −0.5, 1) / sqrt(1.25).
    const mag = Math.hypot(0.5, 1);
    expect(res.normal[0]).toBeCloseTo(0, 5);
    expect(res.normal[1]).toBeCloseTo(-0.5 / mag, 5);
    expect(res.normal[2]).toBeCloseTo(1 / mag, 5);
  });

  it("horizon_y for a vertical gradient lands near the 95th-percentile depth row (±5%)", () => {
    // Ramp covers depth 1..60 across 120 rows → p95 depth ≈ 1 + 0.5*(0.95*119) ≈ 57.525.
    // Horizon y = (57.525 − 1) / 0.5 ≈ 113.05 → ratio ≈ 0.942.
    const frame = verticalGradient(160, 120, 0.5, 1);
    const res = fitGroundPlane([frame]);

    const expectedRatio = 113.05 / 120;
    expect(res.horizon_y_ratio).toBeGreaterThan(expectedRatio - 0.05);
    expect(res.horizon_y_ratio).toBeLessThan(expectedRatio + 0.05);
    expect(res.y_horizon_px).toBeGreaterThanOrEqual(Math.floor((expectedRatio - 0.05) * 120));
    expect(res.y_horizon_px).toBeLessThanOrEqual(Math.ceil((expectedRatio + 0.05) * 120));
  });

  it("treats a horizontal gradient as having no vertical horizon (fallback to 0)", () => {
    const frame = horizontalGradient(160, 120, 0.3);
    const res = fitGroundPlane([frame]);

    // b ≈ 0 → horizon unresolved → returns top-of-frame.
    expect(Math.abs(res.plane.b)).toBeLessThan(1e-6);
    expect(res.horizon_y_ratio).toBe(0);
    expect(res.y_horizon_px).toBe(0);
    // Normal has an x component now.
    expect(Math.abs(res.normal[0])).toBeGreaterThan(0.1);
  });

  it("treats a uniform-depth frame as flat — horizon at top, normal along camera axis", () => {
    const frame = uniformDepth(80, 60, 5);
    const res = fitGroundPlane([frame]);

    expect(res.plane.a).toBeCloseTo(0, 6);
    expect(res.plane.b).toBeCloseTo(0, 6);
    expect(res.plane.c).toBeCloseTo(5, 6);
    expect(res.normal).toEqual([0, 0, 1]);
    expect(res.horizon_y_ratio).toBe(0);
    expect(res.ground_depth_mean).toBeCloseTo(5, 6);
  });

  it("averages across multiple frames — jitter between frames does not fracture the fit", () => {
    // Three frames of the same scene with small per-frame noise in the base.
    const frames = [1, 1.2, 0.9].map((base) => verticalGradient(100, 90, 0.4, base));
    const res = fitGroundPlane(frames);

    expect(res.plane.b).toBeCloseTo(0.4, 3);
    // c averages to ~1.0333 across the three bases.
    expect(res.plane.c).toBeGreaterThan(0.9);
    expect(res.plane.c).toBeLessThan(1.3);
    expect(res.samples).toBeGreaterThan(0);
  });

  it("respects bottomRatio — smaller window still recovers the slope", () => {
    const frame = verticalGradient(120, 90, 0.5, 1);
    const res = fitGroundPlane([frame], { bottomRatio: 0.15 });

    expect(res.plane.b).toBeCloseTo(0.5, 5);
  });

  it("rejects malformed input", () => {
    expect(() => fitGroundPlane([])).toThrow();
    expect(() =>
      fitGroundPlane([{ width: 4, height: 4, data: new Float32Array(3) }]),
    ).toThrow();
    expect(() =>
      fitGroundPlane([{ width: 0, height: 4, data: new Float32Array(0) }]),
    ).toThrow();
  });

  it("throws when sampling yields fewer than 3 ground points", () => {
    // 5×5 frame with stride 4 and bottomRatio 1/3 yields ≤2 samples.
    const frame = uniformDepth(5, 5, 1);
    expect(() => fitGroundPlane([frame], { bottomRatio: 1 / 3, sampleStride: 4 })).toThrow(
      /≥3 ground samples/,
    );
  });

  it("returns unit-length normals", () => {
    const frames = [
      verticalGradient(80, 60, 0.5, 1),
      horizontalGradient(80, 60, 0.3),
      verticalGradient(80, 60, -0.2, 10),
    ];
    for (const f of frames) {
      const res = fitGroundPlane([f]);
      const mag = Math.hypot(...res.normal);
      expect(mag).toBeCloseTo(1, 6);
    }
  });

  it("ground_depth_mean matches the mean of the bottom-third sample", () => {
    // 120-tall frame, bottom third = rows 80..119. Mean depth over that slab for
    // d = 0.5*y + 1 sampled at stride 4 is avg over rows {80,84,...,116} = 0.5 * avg + 1.
    const frame = verticalGradient(80, 120, 0.5, 1);
    const res = fitGroundPlane([frame], { sampleStride: 4, bottomRatio: 1 / 3 });

    const rows: number[] = [];
    for (let y = 80; y < 120; y += 4) rows.push(y);
    const expected = rows.reduce((s, y) => s + (0.5 * y + 1), 0) / rows.length;
    expect(res.ground_depth_mean).toBeCloseTo(expected, 5);
  });
});
