// Live RVM test. RUN_LIVE=1 required. ~60-90 s on typical 10 s clip.

import { describe, expect, it } from "vitest";

const LIVE = process.env.RUN_LIVE === "1";
const describeLive = LIVE ? describe : describe.skip;

const SAMPLE_VIDEO =
  "https://replicate.delivery/pbxt/HqiGGuuwynO7sCHpcQdYQsIf04NotwOrDdbhBf4M6Pou6MGg/butter.mp4";

describeLive("refineMatte (LIVE)", () => {
  it("returns an alpha-mask url for a real clip", async () => {
    const { refineMatte } = await import("@/lib/mask/rvm");
    const res = await refineMatte({
      videoUrl: SAMPLE_VIDEO,
      outputType: "alpha-mask",
    });
    expect(res.matteUrl).toMatch(/^https?:\/\//);
    expect(res.outputType).toBe("alpha-mask");
  }, 180_000);
});
