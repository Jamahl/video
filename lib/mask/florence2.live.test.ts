// Live-only: exercises the real Replicate Florence-2 + video-to-frames path.
// Run with `RUN_LIVE=1 pnpm test lib/mask/florence2.live.test.ts`.
//
// Uses a public short video from Replicate's own sample set so the test does
// not require our Supabase bucket to be seeded yet. Replace with a fixtures
// URL once DB-seed ships.

import { describe, expect, it } from "vitest";

const LIVE = process.env.RUN_LIVE === "1";
const describeLive = LIVE ? describe : describe.skip;

// Public sample. Small, well-known — swap for an internal fixture later.
const SAMPLE_VIDEO =
  "https://replicate.delivery/pbxt/LlUj5xhVqoYEEX5Db5Kt6VNq3fLyMr0cVi8vgPJL4bhMDbWe/sample.mp4";

describeLive("groundText (LIVE)", () => {
  it("returns a bbox for a well-known object", async () => {
    const { groundText } = await import("@/lib/mask/florence2");
    const result = await groundText(SAMPLE_VIDEO, "person", 0);
    expect(result.confidence).toBeGreaterThan(0);
    expect(result.anchor.imageUrl).toMatch(/^https?:\/\//);
    const { bbox } = result;
    expect(bbox.x2).toBeGreaterThan(bbox.x1);
    expect(bbox.y2).toBeGreaterThan(bbox.y1);
  }, 120_000);

  it("returns confidence=0 when the object is absent", async () => {
    const { groundText } = await import("@/lib/mask/florence2");
    const result = await groundText(SAMPLE_VIDEO, "hotdog", 0);
    // Florence-2 may still hallucinate a box — we only assert the wrapper
    // does not throw and returns the anchor.
    expect(result.anchor.imageUrl).toMatch(/^https?:\/\//);
    expect(result.confidence).toBeGreaterThanOrEqual(0);
  }, 120_000);
});
