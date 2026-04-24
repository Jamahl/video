import { describe, it, expect } from "vitest";

import { generateLUT, LUT_3D_SIZE, LUT_PRESETS } from "./generate";

describe("generateLUT", () => {
  it("emits a header + size³ sample rows per preset", () => {
    for (const preset of LUT_PRESETS) {
      const text = generateLUT(preset);
      const lines = text.trim().split("\n");
      expect(lines[0]).toBe(`TITLE "videocursor/${preset}"`);
      expect(lines[1]).toBe(`LUT_3D_SIZE ${LUT_3D_SIZE}`);
      expect(lines[2]).toBe("DOMAIN_MIN 0.0 0.0 0.0");
      expect(lines[3]).toBe("DOMAIN_MAX 1.0 1.0 1.0");
      expect(lines.length - 4).toBe(LUT_3D_SIZE ** 3);
    }
  });

  it("maps pure black to black and pure white to white for the identity-ish presets", () => {
    // `mute` preserves luma, so black stays black, white stays white.
    const lut = generateLUT("mute");
    const samples = parseSamples(lut);
    expect(samples[0]).toEqual([0, 0, 0]);
    expect(samples.at(-1)).toEqual([1, 1, 1]);
  });

  it("noir desaturates every sample (r=g=b)", () => {
    const lut = generateLUT("noir");
    const samples = parseSamples(lut);
    // Sample midway through the grid — some mid-grey-ish colour.
    for (let i = 0; i < samples.length; i += 97) {
      const [r, g, b] = samples[i];
      expect(Math.abs(r - g)).toBeLessThan(1e-6);
      expect(Math.abs(g - b)).toBeLessThan(1e-6);
    }
  });

  it("warm pushes the red axis higher than the blue axis", () => {
    const lut = generateLUT("warm");
    const samples = parseSamples(lut);
    // Pure-grey input at index (r=g=b=0.5).
    const mid = Math.floor(LUT_3D_SIZE / 2);
    const idx = mid + mid * LUT_3D_SIZE + mid * LUT_3D_SIZE * LUT_3D_SIZE;
    const [r, , b] = samples[idx];
    expect(r).toBeGreaterThan(b);
  });

  it("clamps every sample into [0, 1]", () => {
    for (const preset of LUT_PRESETS) {
      const samples = parseSamples(generateLUT(preset));
      for (const [r, g, b] of samples) {
        expect(r).toBeGreaterThanOrEqual(0);
        expect(r).toBeLessThanOrEqual(1);
        expect(g).toBeGreaterThanOrEqual(0);
        expect(g).toBeLessThanOrEqual(1);
        expect(b).toBeGreaterThanOrEqual(0);
        expect(b).toBeLessThanOrEqual(1);
      }
    }
  });
});

function parseSamples(cube: string): Array<[number, number, number]> {
  return cube
    .split("\n")
    .filter((l) => /^\d/.test(l))
    .map((l) => l.trim().split(/\s+/).map(Number) as [number, number, number]);
}
