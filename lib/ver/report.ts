import "server-only";
import type { FrameDiffResult } from "@/lib/ver/frame-diff";
import type { ScoreBatchResult, ScoreItemResult } from "@/lib/ver/quality-scorer";

// VER-4 — eval report renderer.
//
// Given a scoreBatch result (VER-2) and an optional map of per-clip frame-diff
// results (VER-1), produce the markdown dropped at docs/eval/ver-report.md.
// Kept rendering-only so tests can pin the output deterministically.

export type ReportClipExtras = {
  /** Frame-diff output for this (parent, edited) pair, keyed by edited_video_id. */
  frame_diff?: FrameDiffResult;
};

export type RenderReportInput = {
  title?: string;
  generated_at: string; // ISO 8601
  batch: ScoreBatchResult;
  min_pass_rate?: number;
  clip_extras?: Record<string, ReportClipExtras | undefined>;
  /** Free-text notes appended under the header. */
  notes?: string;
};

export function renderReport(input: RenderReportInput): string {
  const title = input.title ?? "VER eval report";
  const lines: string[] = [];
  lines.push(`# ${title}`);
  lines.push("");
  lines.push(`- Generated: \`${input.generated_at}\``);
  lines.push(`- Items: ${input.batch.items.length}`);
  lines.push(
    `- Pass: ${input.batch.pass_count}  ·  Fail: ${input.batch.fail_count}  ·  Error: ${input.batch.error_count}`,
  );
  lines.push(`- Pass rate: ${fmtPct(input.batch.pass_rate)}`);
  if (typeof input.min_pass_rate === "number") {
    const verdict = input.batch.pass_rate >= input.min_pass_rate ? "PASS" : "FAIL";
    lines.push(
      `- Min pass rate: ${fmtPct(input.min_pass_rate)}  →  **${verdict}**`,
    );
  }
  lines.push(`- Mean GPT score: ${input.batch.mean_score.toFixed(2)} / 5`);
  if (input.clip_extras) {
    const ssims = Object.values(input.clip_extras)
      .map((c) => c?.frame_diff?.mean_ssim)
      .filter((x): x is number => typeof x === "number");
    if (ssims.length > 0) {
      const meanSsim = ssims.reduce((a, b) => a + b, 0) / ssims.length;
      lines.push(`- Mean SSIM (across ${ssims.length} clips): ${meanSsim.toFixed(4)}`);
    }
  }
  lines.push(`- Total latency: ${input.batch.total_latency_ms} ms`);
  if (input.notes) {
    lines.push("");
    lines.push(input.notes);
  }

  lines.push("");
  lines.push("## Per-clip results");
  lines.push("");
  lines.push("| # | Clip | Verdict | Score | Mean SSIM | Mean diff | Latency | Notes |");
  lines.push("|---|------|---------|-------|-----------|-----------|---------|-------|");
  for (let i = 0; i < input.batch.items.length; i++) {
    const it = input.batch.items[i];
    const label = escapeMd(it.input.label ?? it.input.video_id);
    const extras = input.clip_extras?.[it.input.video_id];
    const ssim = extras?.frame_diff ? extras.frame_diff.mean_ssim.toFixed(4) : "—";
    const diff = extras?.frame_diff ? extras.frame_diff.mean_diff.toFixed(4) : "—";
    if (it.ok) {
      lines.push(
        `| ${i + 1} | ${label} | ${it.result.verdict} | ${it.result.score} | ${ssim} | ${diff} | ${it.latency_ms} ms | ${escapeMd(truncate(it.result.notes, 120))} |`,
      );
    } else {
      lines.push(
        `| ${i + 1} | ${label} | ERROR | — | ${ssim} | ${diff} | ${it.latency_ms} ms | ${escapeMd(truncate(it.error, 120))} |`,
      );
    }
  }
  if (input.batch.items.length === 0) {
    lines.push("| — | _no fixtures supplied_ | — | — | — | — | — | — |");
  }

  lines.push("");
  lines.push("## Breakdown");
  lines.push("");
  lines.push("<details><summary>Raw GPT notes</summary>");
  lines.push("");
  for (const it of input.batch.items) {
    lines.push(`- **${escapeMd(it.input.label ?? it.input.video_id)}** — ${itemSummary(it)}`);
  }
  lines.push("");
  lines.push("</details>");
  lines.push("");
  return lines.join("\n");
}

function itemSummary(it: ScoreItemResult): string {
  if (!it.ok) return `error: ${escapeMd(it.error)}`;
  return `${it.result.verdict} (score=${it.result.score}): ${escapeMd(it.result.notes)}`;
}

function fmtPct(x: number): string {
  return `${(x * 100).toFixed(1)}%`;
}

function truncate(s: string, n: number): string {
  return s.length <= n ? s : `${s.slice(0, n - 1)}…`;
}

function escapeMd(s: string): string {
  return s.replace(/\|/g, "\\|").replace(/\n/g, " ");
}
