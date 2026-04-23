// Live LORA-2 smoke + cache-reuse test.
// Gated by RUN_LIVE=1 AND REPLICATE_OWNER=<account> (the destination owner for
// the per-clip LoRA model). Actually spends ~1 × ~$0.05 on Replicate per run.
//
//   RUN_LIVE=1 REPLICATE_OWNER=<you> pnpm test lib/lora/train-subject.live.test.ts
//
// Asserts:
//   1. cold training completes under the 20-minute hard ceiling
//   2. second call with the same (video_id, subject_description) hits the
//      cache (cached=true, <3 s)
//
// The cache-reuse assertion is the LORA-4 pre-wire — LORA-4 will plumb the
// same check at the KARD-2 call site. Keeping the assertion here now so a
// future regression is caught before KARD wires the parallel invocation.

import { describe, expect, it } from "vitest";
import { trainSubjectLora } from "./train-subject";
import { LATENCY_BUDGET_SECONDS } from "./constants";

const LIVE = process.env.RUN_LIVE === "1";
const OWNER = process.env.REPLICATE_OWNER;
const describeLive = LIVE && OWNER ? describe : describe.skip;

// Replicate sample mp4 — public, short, has a visible person. Swap for an
// internal fixture once DB-seed ships.
const SAMPLE_VIDEO =
  "https://replicate.delivery/pbxt/LlUj5xhVqoYEEX5Db5Kt6VNq3fLyMr0cVi8vgPJL4bhMDbWe/sample.mp4";
const SAMPLE_DURATION_S = 10;

const TWENTY_MINUTES_MS = 20 * 60 * 1000;
const VIDEO_ID = `lora2-live-${Date.now()}`;

describeLive("trainSubjectLora (LIVE)", () => {
  it(
    "cold run finishes under the 20-minute hard ceiling",
    async () => {
      const result = await trainSubjectLora({
        video_id: VIDEO_ID,
        video_url: SAMPLE_VIDEO,
        duration_s: SAMPLE_DURATION_S,
        subject_description: "person",
        destination: `${OWNER}/videocursor-lora-${VIDEO_ID}` as `${string}/${string}`,
      });
      expect(result.status).toBe("ready");
      expect(result.replicate_model_version).toBeTruthy();
      expect(result.wall_time_ms).toBeLessThan(TWENTY_MINUTES_MS);

      // Informative only: flag whether we landed under the 60 s PRD budget.
      // The aggregate go/no-go is computed by scripts/eval-lora-latency.ts.
      console.log(
        JSON.stringify({
          wall_time_ms: result.wall_time_ms,
          training_seconds: result.training_seconds,
          under_prd_budget: result.wall_time_ms / 1000 < LATENCY_BUDGET_SECONDS,
        }),
      );
    },
    TWENTY_MINUTES_MS + 60_000,
  );

  it(
    "second call with same (video_id, subject_description) is served from cache",
    async () => {
      const t0 = Date.now();
      const result = await trainSubjectLora({
        video_id: VIDEO_ID,
        video_url: SAMPLE_VIDEO,
        duration_s: SAMPLE_DURATION_S,
        subject_description: "person",
        destination: `${OWNER}/videocursor-lora-${VIDEO_ID}` as `${string}/${string}`,
      });
      const elapsed = Date.now() - t0;
      expect(result.cached).toBe(true);
      expect(result.status).toBe("ready");
      expect(result.training_seconds).toBe(0);
      expect(elapsed).toBeLessThan(3_000);
    },
    30_000,
  );
});
