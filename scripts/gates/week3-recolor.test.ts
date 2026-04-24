import { describe, expect, it } from "vitest";

import {
  computeVerdict,
  renderGateReport,
  TARGET_FIRST_ATTEMPT_RATE,
  TARGET_POST_RETRY_RATE,
  GATE_CLIP_COUNT,
} from "./week3-recolor";
import type { EvalClipResult } from "@/lib/eval/runner";

function mkResult(over: Partial<EvalClipResult> = {}): EvalClipResult {
  return {
    clip_id: "recolor-001",
    edit_class: "recolor",
    tool_name: "edit_region",
    manifest_ref: "fixtures/eval/recolor.json",
    ok: true,
    verify_score: 5,
    retried: false,
    latency_ms: 45_000,
    cogs_usd: 1.2,
    job_id: null,
    error: null,
    ...over,
  };
}

// Build a 50-clip run where exactly `firstAttemptPasses` are
// (verify_score=5, retried=false) and `retryPasses` are
// (verify_score=4, retried=true). Remaining slots fail (verify=2).
function makeRun(opts: {
  firstAttemptPasses: number;
  retryPasses: number;
  total?: number;
}): EvalClipResult[] {
  const total = opts.total ?? 50;
  const results: EvalClipResult[] = [];
  for (let i = 0; i < total; i++) {
    const id = `recolor-${String(i + 1).padStart(3, "0")}`;
    if (i < opts.firstAttemptPasses) {
      results.push(mkResult({ clip_id: id, ok: true, verify_score: 5, retried: false }));
    } else if (i < opts.firstAttemptPasses + opts.retryPasses) {
      results.push(mkResult({ clip_id: id, ok: true, verify_score: 4, retried: true }));
    } else {
      results.push(
        mkResult({
          clip_id: id,
          ok: false,
          verify_score: 2,
          retried: true,
          error: "verification_failed_after_retry",
        }),
      );
    }
  }
  return results;
}

describe("PRD Week-3 thresholds are load-bearing constants", () => {
  it("pins first-attempt ≥ 78% and post-retry ≥ 92%", () => {
    expect(TARGET_FIRST_ATTEMPT_RATE).toBe(0.78);
    expect(TARGET_POST_RETRY_RATE).toBe(0.92);
    expect(GATE_CLIP_COUNT).toBe(50);
  });
});

describe("computeVerdict", () => {
  it("GO when first-attempt ≥ 78% AND post-retry ≥ 92%", () => {
    const results = makeRun({ firstAttemptPasses: 40, retryPasses: 6 }); // 80% / 92%
    const v = computeVerdict(results);
    expect(v.firstAttemptRate).toBeGreaterThanOrEqual(TARGET_FIRST_ATTEMPT_RATE);
    expect(v.postRetryRate).toBeGreaterThanOrEqual(TARGET_POST_RETRY_RATE);
    expect(v.firstAttemptOk).toBe(true);
    expect(v.postRetryOk).toBe(true);
    expect(v.passed).toBe(true);
  });

  it("NO-GO when first-attempt falls under the floor (even if post-retry passes)", () => {
    const results = makeRun({ firstAttemptPasses: 35, retryPasses: 12 }); // 70% / 94%
    const v = computeVerdict(results);
    expect(v.firstAttemptOk).toBe(false);
    expect(v.postRetryOk).toBe(true);
    expect(v.passed).toBe(false);
  });

  it("NO-GO when post-retry falls under the floor", () => {
    const results = makeRun({ firstAttemptPasses: 40, retryPasses: 5 }); // 80% / 90%
    const v = computeVerdict(results);
    expect(v.firstAttemptOk).toBe(true);
    expect(v.postRetryOk).toBe(false);
    expect(v.passed).toBe(false);
  });

  it("collects failures (ok=false) in the verdict for triage", () => {
    const results = makeRun({ firstAttemptPasses: 40, retryPasses: 6 });
    const v = computeVerdict(results);
    expect(v.failures).toHaveLength(4); // 50 - 40 - 6 = 4 failures
    expect(v.failures.every((f) => !f.ok)).toBe(true);
  });

  it("is shape-stable on a 10-clip dry subset (script-smoke case)", () => {
    const results = makeRun({
      firstAttemptPasses: 8,
      retryPasses: 1,
      total: 10,
    });
    const v = computeVerdict(results);
    expect(v.total).toBe(10);
    expect(v.firstAttemptRate).toBe(0.8);
    expect(v.postRetryRate).toBe(0.9);
  });
});

describe("renderGateReport", () => {
  const started = new Date("2026-04-24T12:00:00Z");
  const finished = new Date("2026-04-24T12:45:00Z");

  it("stamps ✅ GO in the header when the gate passes", () => {
    const results = makeRun({ firstAttemptPasses: 40, retryPasses: 6 });
    const report = renderGateReport({
      verdict: computeVerdict(results),
      results,
      started,
      finished,
      dry: false,
      manifestRef: "fixtures/eval/recolor.json",
      csvPath: "docs/eval/recolor.csv",
    });
    expect(report).toMatch(/^# Week-3 recolor gate/);
    expect(report).toContain("## Verdict\n\n✅ GO");
    expect(report).toContain("| first-attempt pass rate | 80% | ≥ 78% | ✅ |");
    expect(report).toContain("| post-retry pass rate | 92% | ≥ 92% | ✅ |");
  });

  it("writes `_none_` under ## Failures when every clip passed", () => {
    const results = makeRun({ firstAttemptPasses: 50, retryPasses: 0 });
    const report = renderGateReport({
      verdict: computeVerdict(results),
      results,
      started,
      finished,
      dry: false,
      manifestRef: "fixtures/eval/recolor.json",
      csvPath: "docs/eval/recolor.csv",
    });
    expect(report).toMatch(/## Failures\n\n_none_/);
  });

  it("stamps ❌ NO-GO + lists failures when the gate fails", () => {
    const results = makeRun({ firstAttemptPasses: 20, retryPasses: 10 });
    const report = renderGateReport({
      verdict: computeVerdict(results),
      results,
      started,
      finished,
      dry: false,
      manifestRef: "fixtures/eval/recolor.json",
      csvPath: "docs/eval/recolor.csv",
    });
    expect(report).toContain("## Verdict\n\n❌ NO-GO");
    expect(report).toContain("| first-attempt pass rate | 40% | ≥ 78% | ❌ |");
    expect(report).toContain("verification_failed_after_retry");
    expect(report).toContain("iterate KARD-7, re-run");
  });

  it("adds a DRY-RUN banner when dry=true", () => {
    const results = makeRun({ firstAttemptPasses: 50, retryPasses: 0 });
    const report = renderGateReport({
      verdict: computeVerdict(results),
      results,
      started,
      finished,
      dry: true,
      manifestRef: "fixtures/eval/recolor.json",
      csvPath: "docs/eval/recolor.csv",
    });
    expect(report).toContain("DRY RUN");
  });

  it("renders one per-clip table row per result", () => {
    const results = makeRun({ firstAttemptPasses: 2, retryPasses: 1, total: 5 });
    const report = renderGateReport({
      verdict: computeVerdict(results),
      results,
      started,
      finished,
      dry: true,
      manifestRef: "fixtures/eval/recolor.json",
      csvPath: "docs/eval/recolor.csv",
    });
    // 5 clips → 5 body rows under the per-clip table header.
    const body = report.split("## Per-clip")[1];
    const rowMatches = body.match(/\| \d{2} \| `recolor-\d{3}` \|/g);
    expect(rowMatches).toHaveLength(5);
  });
});
