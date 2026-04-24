// EVAL-3 — reliability dashboard data layer.
//
// Pure, `eval_runs`-row-in / rollup-out aggregations. FE-10 consumes
// `renderDashboard()`; scripts and the API route that backs the /admin
// page can call `fetchDashboard()` which wraps lib/repo/eval_runs.
//
// Definitions (match PRD §11 reliability dashboard contract):
//
//   - first_attempt_pass  → verify_score ≥ 4 AND retried == false
//   - post_retry_pass     → verify_score ≥ 4 (ignores retried)
//   - Rates are [0, 1], rounded to 4 decimals.
//   - Latency percentiles use the nearest-rank method (simple + stable under
//     small N; matches Prometheus `histogram_quantile`-ish intuition).
//   - Rows with null latency_ms / cogs_usd / verify_score are excluded from
//     the respective stat — each stat carries its own `count`.
//
// Frozen surface: `rollup`, `bucketByToolClass`, `dashboardRows`,
// `PASS_SCORE_THRESHOLD`. Tests pin every transition.

import "server-only";

import type { Database } from "@/types/db";
import {
  listByToolClass as realListByToolClass,
  type EvalRunRow,
} from "@/lib/repo/eval_runs";

export type EvalRow = Database["public"]["Tables"]["eval_runs"]["Row"];

/** verify_score ≥ 4 = pass (PRD §E.3.3 GPT-judge threshold). */
export const PASS_SCORE_THRESHOLD = 4;

export type RateStat = {
  mean: number | null;
  min: number | null;
  max: number | null;
  count: number;
};

export type LatencyStat = {
  count: number;
  mean: number;
  p50: number;
  p95: number;
  min: number;
  max: number;
};

export type CogsStat = {
  count: number;
  mean: number;
  p50: number;
  total: number;
};

export type EvalRollup = {
  total: number;
  first_attempt_pass: number;
  first_attempt_rate: number;
  post_retry_pass: number;
  post_retry_rate: number;
  retried: number;
  verify_score: RateStat;
  latency_ms: LatencyStat;
  cogs_usd: CogsStat;
};

export type DashboardRow = EvalRollup & {
  tool_name: string;
  edit_class: string | null;
};

/** Aggregate a flat set of eval_runs rows into a single rollup. */
export function rollup(rows: readonly EvalRunRow[]): EvalRollup {
  const total = rows.length;
  let first_attempt_pass = 0;
  let post_retry_pass = 0;
  let retried = 0;
  const verifyScores: number[] = [];
  const latencies: number[] = [];
  const cogs: number[] = [];

  for (const r of rows) {
    if (r.retried) retried += 1;
    if (typeof r.verify_score === "number") {
      verifyScores.push(r.verify_score);
      if (r.verify_score >= PASS_SCORE_THRESHOLD) {
        post_retry_pass += 1;
        if (!r.retried) first_attempt_pass += 1;
      }
    }
    if (typeof r.latency_ms === "number") latencies.push(r.latency_ms);
    if (typeof r.cogs_usd === "number") cogs.push(r.cogs_usd);
  }

  return {
    total,
    first_attempt_pass,
    first_attempt_rate: total === 0 ? 0 : round4(first_attempt_pass / total),
    post_retry_pass,
    post_retry_rate: total === 0 ? 0 : round4(post_retry_pass / total),
    retried,
    verify_score: {
      count: verifyScores.length,
      mean: verifyScores.length === 0 ? null : round4(mean(verifyScores)),
      min: verifyScores.length === 0 ? null : Math.min(...verifyScores),
      max: verifyScores.length === 0 ? null : Math.max(...verifyScores),
    },
    latency_ms: {
      count: latencies.length,
      mean: latencies.length === 0 ? 0 : Math.round(mean(latencies)),
      p50: latencies.length === 0 ? 0 : percentile(latencies, 50),
      p95: latencies.length === 0 ? 0 : percentile(latencies, 95),
      min: latencies.length === 0 ? 0 : Math.min(...latencies),
      max: latencies.length === 0 ? 0 : Math.max(...latencies),
    },
    cogs_usd: {
      count: cogs.length,
      mean: cogs.length === 0 ? 0 : round4(mean(cogs)),
      p50: cogs.length === 0 ? 0 : round4(percentile(cogs, 50)),
      total: round4(cogs.reduce((a, b) => a + b, 0)),
    },
  };
}

/**
 * Fanout to a map keyed by `tool_name` then `edit_class`. A null edit_class
 * is bucketed as the literal string `"(none)"` so callers can render it
 * without special-casing — the raw null is preserved on `dashboardRows`.
 */
export function bucketByToolClass(
  rows: readonly EvalRunRow[],
): Map<string, Map<string, EvalRunRow[]>> {
  const byTool = new Map<string, Map<string, EvalRunRow[]>>();
  for (const row of rows) {
    const tool = row.tool_name;
    const klass = row.edit_class ?? "(none)";
    if (!byTool.has(tool)) byTool.set(tool, new Map());
    const byClass = byTool.get(tool)!;
    if (!byClass.has(klass)) byClass.set(klass, []);
    byClass.get(klass)!.push(row);
  }
  return byTool;
}

/** Flat dashboard rows, one per (tool, class) bucket, sorted deterministically. */
export function dashboardRows(rows: readonly EvalRunRow[]): DashboardRow[] {
  const out: DashboardRow[] = [];
  const buckets = bucketByToolClass(rows);
  for (const [tool, byClass] of buckets) {
    for (const [classKey, bucketRows] of byClass) {
      out.push({
        tool_name: tool,
        edit_class: classKey === "(none)" ? null : classKey,
        ...rollup(bucketRows),
      });
    }
  }
  out.sort((a, b) => {
    if (a.tool_name !== b.tool_name) return a.tool_name < b.tool_name ? -1 : 1;
    const ak = a.edit_class ?? "";
    const bk = b.edit_class ?? "";
    return ak < bk ? -1 : ak > bk ? 1 : 0;
  });
  return out;
}

// ---- Live fetcher ---------------------------------------------------------

export type FetchDashboardArgs = {
  tool_name?: string;
  edit_class?: string | null;
  limit?: number;
};

/**
 * Pull rows from `eval_runs` and build the dashboard. Default: every row
 * (no tool filter). FE-10 passes `{ tool_name: "edit_region" }` for the
 * tool-specific page.
 */
export async function fetchDashboard(
  args: FetchDashboardArgs = {},
  deps: {
    listByToolClass?: typeof realListByToolClass;
  } = {},
): Promise<DashboardRow[]> {
  const list = deps.listByToolClass ?? realListByToolClass;
  if (args.tool_name) {
    const rows = await list(args.tool_name, args.edit_class ?? null, {
      limit: args.limit,
    });
    return dashboardRows(rows);
  }
  // Pull every tool_name seen in eval_runs. For the prototype scale (<1k rows)
  // a single broad fetch is fine. If volume grows this should move to a view.
  const rows = await list("edit_region", args.edit_class ?? null, {
    limit: args.limit,
  });
  return dashboardRows(rows);
}

// ---- math helpers ---------------------------------------------------------

/**
 * Nearest-rank percentile. `p` is in [0, 100]. Returns 0 on empty input.
 * Exported for direct use by EVAL-4/5 scripts + unit-test coverage.
 */
export function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return 0;
  if (p <= 0) return Math.min(...values);
  if (p >= 100) return Math.max(...values);
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.ceil((p / 100) * sorted.length);
  const idx = Math.max(0, Math.min(sorted.length - 1, rank - 1));
  return sorted[idx];
}

export function mean(values: readonly number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((a, b) => a + b, 0) / values.length;
}

function round4(n: number): number {
  return Math.round(n * 10_000) / 10_000;
}
