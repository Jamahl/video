import { describe, expect, it, vi } from "vitest";

import {
  bucketByToolClass,
  dashboardRows,
  fetchDashboard,
  mean,
  PASS_SCORE_THRESHOLD,
  percentile,
  rollup,
} from "./dashboard";
import type { EvalRunRow } from "@/lib/repo/eval_runs";

// ---- fixtures --------------------------------------------------------------

function r(over: Partial<EvalRunRow> = {}): EvalRunRow {
  return {
    id: "00000000-0000-4000-8000-000000000000",
    tool_name: "edit_region",
    clip_ref: "recolor-001",
    edit_class: "recolor",
    manifest_ref: "fixtures/eval/recolor.json",
    job_id: null,
    verify_score: 5,
    retried: false,
    latency_ms: 1000,
    cogs_usd: 0.25,
    notes: null,
    created_at: "2026-04-24T00:00:00Z",
    ...over,
  } as EvalRunRow;
}

// ---- rollup ----------------------------------------------------------------

describe("rollup — PRD §11 pass-rate contract", () => {
  it("splits first-attempt vs post-retry by (verify_score ≥ 4) AND (!retried)", () => {
    const rows: EvalRunRow[] = [
      r({ verify_score: 5, retried: false }), // first-attempt
      r({ verify_score: 4, retried: false }), // first-attempt
      r({ verify_score: 4, retried: true }), // post-retry only
      r({ verify_score: 3, retried: true }), // fail
      r({ verify_score: 1, retried: false }), // fail
    ];
    const out = rollup(rows);
    expect(out.total).toBe(5);
    expect(out.first_attempt_pass).toBe(2);
    expect(out.post_retry_pass).toBe(3);
    expect(out.retried).toBe(2);
    expect(out.first_attempt_rate).toBeCloseTo(0.4, 5);
    expect(out.post_retry_rate).toBeCloseTo(0.6, 5);
  });

  it("uses PASS_SCORE_THRESHOLD = 4 as the pass cutoff", () => {
    expect(PASS_SCORE_THRESHOLD).toBe(4);
    const out = rollup([
      r({ verify_score: 3.99, retried: false }),
      r({ verify_score: 4, retried: false }),
    ]);
    expect(out.first_attempt_pass).toBe(1);
  });

  it("ignores rows with null verify_score in the pass stats but counts them toward total", () => {
    const out = rollup([
      r({ verify_score: 5, retried: false }),
      r({ verify_score: null, retried: false }),
    ]);
    expect(out.total).toBe(2);
    expect(out.first_attempt_pass).toBe(1);
    expect(out.first_attempt_rate).toBeCloseTo(0.5, 5);
    expect(out.verify_score.count).toBe(1);
    expect(out.verify_score.mean).toBe(5);
  });

  it("returns zero rates for an empty set without dividing by zero", () => {
    const out = rollup([]);
    expect(out.total).toBe(0);
    expect(out.first_attempt_rate).toBe(0);
    expect(out.post_retry_rate).toBe(0);
    expect(out.verify_score.mean).toBeNull();
    expect(out.latency_ms.mean).toBe(0);
    expect(out.latency_ms.p50).toBe(0);
    expect(out.latency_ms.p95).toBe(0);
    expect(out.cogs_usd.total).toBe(0);
  });

  it("computes latency mean / p50 / p95 / min / max from non-null rows only", () => {
    const latencies = [100, 200, 300, 400, 500, 600, 700, 800, 900, 1000];
    const rows = latencies.map((l) => r({ latency_ms: l }));
    rows.push(r({ latency_ms: null }));
    const out = rollup(rows);
    expect(out.latency_ms.count).toBe(10);
    expect(out.latency_ms.min).toBe(100);
    expect(out.latency_ms.max).toBe(1000);
    expect(out.latency_ms.mean).toBe(550);
    expect(out.latency_ms.p50).toBe(500); // nearest-rank @ idx 4 of sorted [100..1000]
    expect(out.latency_ms.p95).toBe(1000); // nearest-rank @ idx 9
  });

  it("rounds monetary values to 4 decimals and sums COGS across the set", () => {
    const rows = [
      r({ cogs_usd: 0.33333 }),
      r({ cogs_usd: 0.66667 }),
      r({ cogs_usd: null }),
      r({ cogs_usd: 1 }),
    ];
    const out = rollup(rows);
    expect(out.cogs_usd.count).toBe(3);
    expect(out.cogs_usd.total).toBeCloseTo(2, 5);
    expect(out.cogs_usd.mean).toBeCloseTo(0.6667, 4);
  });

  it("tracks retried count independent of pass/fail", () => {
    const out = rollup([
      r({ retried: true, verify_score: 5 }),
      r({ retried: true, verify_score: 2 }),
      r({ retried: false, verify_score: 5 }),
    ]);
    expect(out.retried).toBe(2);
  });
});

// ---- bucketByToolClass + dashboardRows ------------------------------------

describe("bucketByToolClass", () => {
  it("groups rows by (tool_name, edit_class) and treats null class as (none)", () => {
    const rows = [
      r({ tool_name: "edit_region", edit_class: "recolor" }),
      r({ tool_name: "edit_region", edit_class: "remove" }),
      r({ tool_name: "restyle", edit_class: null }),
      r({ tool_name: "edit_region", edit_class: "recolor" }),
    ];
    const buckets = bucketByToolClass(rows);
    expect(buckets.size).toBe(2);
    expect(buckets.get("edit_region")!.get("recolor")).toHaveLength(2);
    expect(buckets.get("edit_region")!.get("remove")).toHaveLength(1);
    expect(buckets.get("restyle")!.get("(none)")).toHaveLength(1);
  });
});

describe("dashboardRows", () => {
  it("emits one row per bucket sorted by (tool_name, edit_class)", () => {
    const rows: EvalRunRow[] = [
      r({ tool_name: "restyle", edit_class: null, verify_score: 4, retried: false }),
      r({
        tool_name: "edit_region",
        edit_class: "recolor",
        verify_score: 5,
        retried: false,
        latency_ms: 1000,
        cogs_usd: 0.2,
      }),
      r({
        tool_name: "edit_region",
        edit_class: "recolor",
        verify_score: 3,
        retried: true,
        latency_ms: null,
        cogs_usd: null,
      }),
      r({
        tool_name: "edit_region",
        edit_class: "remove",
        verify_score: 5,
        retried: false,
      }),
    ];
    const out = dashboardRows(rows);
    expect(out.map((d) => [d.tool_name, d.edit_class])).toEqual([
      ["edit_region", "recolor"],
      ["edit_region", "remove"],
      ["restyle", null],
    ]);
    const recolor = out[0];
    expect(recolor.total).toBe(2);
    expect(recolor.first_attempt_pass).toBe(1);
    expect(recolor.post_retry_pass).toBe(1);
    expect(recolor.first_attempt_rate).toBeCloseTo(0.5, 5);
    expect(recolor.latency_ms.count).toBe(1);
    expect(recolor.cogs_usd.total).toBeCloseTo(0.2, 5);
  });

  it("returns the null edit_class on the output (not the (none) sentinel)", () => {
    const [row] = dashboardRows([
      r({ tool_name: "restyle", edit_class: null, verify_score: 5 }),
    ]);
    expect(row.edit_class).toBeNull();
  });
});

// ---- fetchDashboard -------------------------------------------------------

describe("fetchDashboard", () => {
  it("fetches rows for a tool/class via listByToolClass and hands them to the aggregator", async () => {
    const listByToolClass = vi.fn(async () => [
      r({ tool_name: "edit_region", edit_class: "recolor", verify_score: 5 }),
      r({ tool_name: "edit_region", edit_class: "recolor", verify_score: 3 }),
    ]);
    const out = await fetchDashboard(
      { tool_name: "edit_region", edit_class: "recolor" },
      { listByToolClass },
    );
    expect(listByToolClass).toHaveBeenCalledWith("edit_region", "recolor", {
      limit: undefined,
    });
    expect(out).toHaveLength(1);
    expect(out[0].total).toBe(2);
    expect(out[0].first_attempt_pass).toBe(1);
  });

  it("forwards the limit option so the dashboard can cap history", async () => {
    const listByToolClass = vi.fn(async () => []);
    await fetchDashboard(
      { tool_name: "edit_region", limit: 50 },
      { listByToolClass },
    );
    expect(listByToolClass).toHaveBeenCalledWith("edit_region", null, {
      limit: 50,
    });
  });
});

// ---- helpers --------------------------------------------------------------

describe("percentile (nearest-rank)", () => {
  it("returns 0 on empty input", () => {
    expect(percentile([], 50)).toBe(0);
  });
  it("returns the single value for any p when n=1", () => {
    expect(percentile([42], 5)).toBe(42);
    expect(percentile([42], 50)).toBe(42);
    expect(percentile([42], 99)).toBe(42);
  });
  it("gives a stable p50 for a known sequence", () => {
    expect(percentile([10, 20, 30, 40, 50], 50)).toBe(30);
    expect(percentile([10, 20, 30, 40, 50, 60], 50)).toBe(30);
  });
  it("gives p95 = max for small N (nearest-rank pushes to top)", () => {
    expect(percentile([100, 200, 300, 400, 500], 95)).toBe(500);
  });
  it("unsorted inputs sort internally — caller keeps their array order", () => {
    const input = [5, 1, 4, 2, 3];
    const p = percentile(input, 50);
    expect(p).toBe(3);
    expect(input).toEqual([5, 1, 4, 2, 3]);
  });
});

describe("mean", () => {
  it("0 on empty, arithmetic mean otherwise", () => {
    expect(mean([])).toBe(0);
    expect(mean([1, 2, 3, 4])).toBe(2.5);
  });
});
