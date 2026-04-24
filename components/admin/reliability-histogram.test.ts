import { describe, expect, it } from "vitest";
import { verifyScoreHistogram } from "./reliability-histogram";
import type { EvalRunRow } from "@/lib/repo/eval_runs";

function row(verify_score: number | null): EvalRunRow {
  return {
    id: String(Math.random()),
    clip_ref: "c",
    cogs_usd: null,
    created_at: "2026-04-24T00:00:00Z",
    edit_class: null,
    job_id: null,
    latency_ms: null,
    manifest_ref: null,
    notes: null,
    retried: false,
    tool_name: "edit_region",
    verify_score,
  } as EvalRunRow;
}

describe("verifyScoreHistogram", () => {
  it("buckets by floor() + counts missing separately", () => {
    const bins = verifyScoreHistogram([
      row(null),
      row(null),
      row(0.5),
      row(1.5),
      row(2.99),
      row(3),
      row(3.7),
      row(4.2),
      row(5),
      row(4.99),
    ]);
    const by = (l: string) => bins.find((b) => b.label === l)!.count;
    expect(by("missing")).toBe(2);
    expect(by("0–1")).toBe(1);
    expect(by("1–2")).toBe(1);
    expect(by("2–3")).toBe(1);
    expect(by("3–4")).toBe(2);
    expect(by("4–5")).toBe(3);
  });

  it("handles empty input", () => {
    const bins = verifyScoreHistogram([]);
    expect(bins.every((b) => b.count === 0)).toBe(true);
  });
});
