#!/usr/bin/env tsx
// VER-3 — regression gate.
//
// Runs lib/ver/quality-scorer.scoreBatch over a JSON fixture set and exits
// non-zero when the aggregate pass rate falls below the configured
// threshold. Default fixture path: evals/ver-fixtures.json.
//
// The run burns OpenAI + Supabase credit, so we gate it behind RUN_LIVE=1.
// Without RUN_LIVE the script performs offline validation only — it parses
// the fixture manifest, prints the planned batch, and exits 0.
//
// Usage:
//   tsx scripts/ver-regression-gate.ts            # dry parse (no RUN_LIVE)
//   RUN_LIVE=1 tsx scripts/ver-regression-gate.ts # full gate
//   RUN_LIVE=1 VER_FIXTURES=evals/other.json tsx scripts/ver-regression-gate.ts

import "server-only";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { loadFixtures, runGate, type GateResult } from "@/lib/ver/regression-gate";

async function main(): Promise<void> {
  const fixturesPath = resolve(
    process.env.VER_FIXTURES ?? "evals/ver-fixtures.json",
  );
  const raw = await readFile(fixturesPath, "utf8");
  const fixtures = loadFixtures(raw, fixturesPath);
  const live = process.env.RUN_LIVE === "1";

  if (!live) {
    console.log(
      `[ver-gate] dry run (RUN_LIVE!=1) — ${fixtures.items.length} item(s) in ${fixturesPath}`,
    );
    console.log(
      `[ver-gate] min_pass_rate=${fixtures.min_pass_rate} — skipping live verify_edit calls`,
    );
    return;
  }

  if (fixtures.items.length === 0) {
    console.log(
      `[ver-gate] RUN_LIVE=1 but fixture set is empty; nothing to check`,
    );
    return;
  }

  const result = await runGate(fixtures);
  printReport(result);
  if (!result.passed) {
    process.exitCode = 1;
  }
}

function printReport(r: GateResult): void {
  const pct = (r.batch.pass_rate * 100).toFixed(1);
  console.log(
    `[ver-gate] pass=${r.batch.pass_count} fail=${r.batch.fail_count} err=${r.batch.error_count} pass_rate=${pct}% (min=${(r.min_pass_rate * 100).toFixed(0)}%)`,
  );
  for (const it of r.batch.items) {
    const tag = it.input.label ?? it.input.video_id;
    if (it.ok) {
      console.log(
        `  [${it.result.verdict}] ${tag}  score=${it.result.score}  ${it.latency_ms}ms  ${truncate(it.result.notes, 80)}`,
      );
    } else {
      console.log(`  [ERR ] ${tag}  ${it.error}`);
    }
  }
  console.log(r.passed ? "[ver-gate] PASS" : "[ver-gate] FAIL");
}

function truncate(s: string, n: number): string {
  return s.length <= n ? s : `${s.slice(0, n - 1)}…`;
}

main().catch((err) => {
  console.error(`[ver-gate] crash: ${err instanceof Error ? err.stack ?? err.message : String(err)}`);
  process.exit(2);
});
