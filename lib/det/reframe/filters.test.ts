import { describe, it, expect } from "vitest";

import {
  buildCenterCropFilter,
  buildPadFilter,
  buildTrackingCropFilter,
} from "./filters";

describe("buildCenterCropFilter", () => {
  it("emits a min()-based crop + scale for 9:16 target", () => {
    const f = buildCenterCropFilter("9:16");
    expect(f).toContain(`crop='min(iw\\,ih*0.5625)':'min(ih\\,iw/0.5625)'`);
    expect(f).toContain("scale=1080:1920");
    expect(f).toContain("setsar=1");
  });
  it("scales to canonical dims per aspect", () => {
    expect(buildCenterCropFilter("16:9")).toContain("scale=1920:1080");
    expect(buildCenterCropFilter("1:1")).toContain("scale=1080:1080");
    expect(buildCenterCropFilter("4:5")).toContain("scale=1080:1350");
  });
});

describe("buildPadFilter", () => {
  it("scales-to-fit then letterboxes to target dims", () => {
    const f = buildPadFilter("9:16");
    expect(f).toContain(
      "scale=1080:1920:force_original_aspect_ratio=decrease",
    );
    expect(f).toContain("pad=1080:1920:(ow-iw)/2:(oh-ih)/2");
    expect(f).toContain("setsar=1");
  });
});

describe("buildTrackingCropFilter", () => {
  it("includes a piecewise-linear x expression + final scale", () => {
    const f = buildTrackingCropFilter("9:16", [
      { t: 0, xPct: 0.2 },
      { t: 3, xPct: 0.8 },
    ]);
    expect(f).toContain(`crop=min(iw\\,ih*0.5625)`);
    // First keyframe → between(t, 0, 3) interpolation.
    expect(f).toMatch(/if\(between\(t\\,0\\,3\)\\,/);
    expect(f).toContain("0.2+(0.8-0.2)*(t-0)/3");
    expect(f).toContain("max(0\\,min(iw-min(iw\\,ih*0.5625)");
    expect(f).toContain("scale=1080:1920");
  });

  it("throws on empty keyframes", () => {
    expect(() => buildTrackingCropFilter("9:16", [])).toThrow(/empty/);
  });

  it("sorts + dedupes keyframes by time", () => {
    const f = buildTrackingCropFilter("9:16", [
      { t: 3, xPct: 0.8 },
      { t: 0, xPct: 0.2 },
      { t: 3, xPct: 0.9 }, // duplicate time — dropped
    ]);
    // Only the 0→3 piece should appear; no 3→3 piece (division by zero).
    expect(f).toMatch(/if\(between\(t\\,0\\,3\)/);
    expect(f).not.toMatch(/if\(between\(t\\,3\\,3\)/);
  });
});
