import type { EvalRunRow } from "@/lib/repo/eval_runs";

// FE-10 · verify_score histogram buckets. PRD §E.3.3 uses a 1–5 GPT judge
// scale; we surface 0 as a "null / not scored" bucket so missing rows don't
// silently vanish.

export type HistogramBin = {
  label: string;
  min: number;
  max: number;
  count: number;
};

export function verifyScoreHistogram(
  rows: readonly EvalRunRow[],
): HistogramBin[] {
  const bins: HistogramBin[] = [
    { label: "missing", min: -Infinity, max: 0, count: 0 },
    { label: "0–1", min: 0, max: 1, count: 0 },
    { label: "1–2", min: 1, max: 2, count: 0 },
    { label: "2–3", min: 2, max: 3, count: 0 },
    { label: "3–4", min: 3, max: 4, count: 0 },
    { label: "4–5", min: 4, max: 5, count: 0 },
  ];
  for (const r of rows) {
    const v = r.verify_score;
    if (v === null || v === undefined) {
      bins[0].count++;
      continue;
    }
    // Nearest-bucket lower bound, treat ≥5 as top bucket.
    const idx = Math.max(1, Math.min(5, Math.floor(v) + 1));
    bins[idx].count++;
  }
  return bins;
}
