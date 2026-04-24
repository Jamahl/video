// EVAL-2 — eval runner core.
//
// Pure, DI-friendly. The CLI (scripts/eval/run.ts) wires this up with the
// real dispatcher + createEvalRun; tests inject stubs so the runner can be
// exercised offline.
//
// CSV + eval_runs shapes match PRD §11 reliability dashboard inputs:
// verify_score, retried, latency_ms, cogs_usd per (tool, class, clip).

import "server-only";

import { readFile } from "node:fs/promises";
import { join } from "node:path";

import type { EditClass, EvalClipFixture, EvalManifest } from "./types";
import { evalManifestSchema } from "./types";

export type EvalClipResult = {
  clip_id: string;
  edit_class: EditClass;
  tool_name: string;
  manifest_ref: string;
  ok: boolean;
  verify_score: number | null;
  retried: boolean;
  latency_ms: number;
  cogs_usd: number | null;
  job_id: string | null;
  error: string | null;
};

export type EvalDispatchArgs = {
  tool_name: string;
  clip: EvalClipFixture;
};

export type EvalDispatchFn = (
  args: EvalDispatchArgs,
) => Promise<EvalToolOutcome>;

export type EvalToolOutcome = {
  ok: boolean;
  job_id: string | null;
  /** 0-5 GPT judge score (PRD §E.3.3). null when the tool never reached verify. */
  verify_score: number | null;
  retried: boolean;
  latency_ms: number;
  cogs_usd: number | null;
  error: string | null;
};

export type RunEvalSetOptions = {
  toolName: string;
  editClass: EditClass;
  /** Optional cap — default runs the full manifest. */
  limit?: number;
  /** Injectable dispatcher so tests stay offline. Default hits `dispatchTool`. */
  dispatch: EvalDispatchFn;
  /** Called after each clip completes — used by the CLI for progress logging. */
  onProgress?: (result: EvalClipResult, index: number, total: number) => void;
};

export async function runEvalSet(
  manifest: EvalManifest,
  manifestRef: string,
  opts: RunEvalSetOptions,
): Promise<EvalClipResult[]> {
  if (manifest.edit_class !== opts.editClass) {
    throw new Error(
      `manifest edit_class (${manifest.edit_class}) does not match requested (${opts.editClass})`,
    );
  }
  const clips =
    opts.limit && opts.limit > 0
      ? manifest.clips.slice(0, opts.limit)
      : manifest.clips;

  const results: EvalClipResult[] = [];
  for (let i = 0; i < clips.length; i++) {
    const clip = clips[i];
    const outcome = await opts.dispatch({ tool_name: opts.toolName, clip });
    const result: EvalClipResult = {
      clip_id: clip.clip_id,
      edit_class: clip.edit_class,
      tool_name: opts.toolName,
      manifest_ref: manifestRef,
      ok: outcome.ok,
      verify_score: outcome.verify_score,
      retried: outcome.retried,
      latency_ms: outcome.latency_ms,
      cogs_usd: outcome.cogs_usd,
      job_id: outcome.job_id,
      error: outcome.error,
    };
    results.push(result);
    opts.onProgress?.(result, i, clips.length);
  }
  return results;
}

// ---- Manifest loader -------------------------------------------------------

export async function loadManifestForClass(
  dir: string,
  editClass: EditClass,
): Promise<{ manifest: EvalManifest; ref: string }> {
  const file = `${editClass}.json`;
  const path = join(dir, file);
  const raw = await readFile(path, "utf8");
  const parsed = evalManifestSchema.parse(JSON.parse(raw));
  return { manifest: parsed, ref: `fixtures/eval/${file}` };
}

// ---- CSV writer ------------------------------------------------------------

export const CSV_COLUMNS = [
  "clip_id",
  "edit_class",
  "tool_name",
  "manifest_ref",
  "ok",
  "verify_score",
  "retried",
  "latency_ms",
  "cogs_usd",
  "job_id",
  "error",
] as const;

export function renderCsv(results: EvalClipResult[]): string {
  const header = CSV_COLUMNS.join(",");
  const lines = results.map((r) =>
    CSV_COLUMNS.map((col) => csvCell(r[col])).join(","),
  );
  return [header, ...lines].join("\n") + "\n";
}

function csvCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "boolean") return value ? "true" : "false";
  const s = String(value);
  // RFC 4180: quote if the cell contains comma, quote, CR or LF.
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

// ---- Aggregate stats for console summary -----------------------------------

export type EvalSummary = {
  total: number;
  passed: number;
  first_attempt_pass: number;
  post_retry_pass: number;
  mean_verify_score: number | null;
  mean_latency_ms: number;
  total_cogs_usd: number;
};

export function summarize(results: EvalClipResult[]): EvalSummary {
  const scored = results.filter(
    (r) => typeof r.verify_score === "number",
  ) as Array<EvalClipResult & { verify_score: number }>;
  const passed = results.filter((r) => r.ok).length;
  const firstAttempt = results.filter((r) => r.ok && !r.retried).length;
  const postRetry = passed; // "post-retry" % includes first-attempt passes
  const meanScore = scored.length
    ? scored.reduce((a, r) => a + r.verify_score, 0) / scored.length
    : null;
  const meanLatency = results.length
    ? results.reduce((a, r) => a + r.latency_ms, 0) / results.length
    : 0;
  const totalCogs = results.reduce((a, r) => a + (r.cogs_usd ?? 0), 0);
  return {
    total: results.length,
    passed,
    first_attempt_pass: firstAttempt,
    post_retry_pass: postRetry,
    mean_verify_score: meanScore,
    mean_latency_ms: meanLatency,
    total_cogs_usd: totalCogs,
  };
}
