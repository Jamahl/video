// Live-only SAM2 propagation test. Gated by RUN_LIVE=1.
//
// Uses a public Replicate sample video + a hand-picked bbox so the test does
// not depend on Florence-2. Long timeout — SAM2 video runs can take 60-90 s.

import { describe, expect, it } from "vitest";

const LIVE = process.env.RUN_LIVE === "1";
const describeLive = LIVE ? describe : describe.skip;

const SAMPLE_VIDEO =
  "https://replicate.delivery/pbxt/LlUj5xhVqoYEEX5Db5Kt6VNq3fLyMr0cVi8vgPJL4bhMDbWe/sample.mp4";

describeLive("propagateMask (LIVE)", () => {
  it("returns a mask video URL for a bbox click", async () => {
    const { propagateMask } = await import("@/lib/mask/sam2");
    const result = await propagateMask(
      SAMPLE_VIDEO,
      { x1: 100, y1: 80, x2: 400, y2: 500 },
      0,
    );
    expect(result.maskVideoUrl).toMatch(/^https?:\/\//);
    expect(result.outputs.length).toBeGreaterThan(0);
    expect(result.clickFrameIndex).toBe(0);
    expect(result.clickCoordinate).toEqual({ x: 250, y: 290 });
  }, 180_000);
});
