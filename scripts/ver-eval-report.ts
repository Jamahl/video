#!/usr/bin/env tsx
// VER-4 — render docs/eval/ver-report.md from the VER-2/3 fixture set.
//
// Wraps scoreBatch over the configured fixtures, optionally layers VER-1
// frame-diff metrics on top, and writes a single markdown artifact that
// the dashboard + weekly retro can read.
//
// Gated by RUN_LIVE=1. Without it the script writes a no-op stub so the
// committed artifact stays valid and the docs link never 404s.
//
// Usage:
//   pnpm ver:report                      # writes stub using empty batch
//   RUN_LIVE=1 pnpm ver:report           # runs full batch
//   RUN_LIVE=1 VER_REPORT_SKIP_DIFF=1 pnpm ver:report  # GPT scores only

import "server-only";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { loadFixtures } from "@/lib/ver/regression-gate";
import { scoreBatch } from "@/lib/ver/quality-scorer";
import { computeFrameDiffByIds } from "@/lib/ver/frame-diff";
import { renderReport, type ReportClipExtras } from "@/lib/ver/report";

async function main(): Promise<void> {
  const fixturesPath = resolve(
    process.env.VER_FIXTURES ?? "evals/ver-fixtures.json",
  );
  const outPath = resolve(
    process.env.VER_REPORT_PATH ?? "docs/eval/ver-report.md",
  );
  const fixtures = loadFixtures(await readFile(fixturesPath, "utf8"), fixturesPath);
  const live = process.env.RUN_LIVE === "1";
  const skipDiff = process.env.VER_REPORT_SKIP_DIFF === "1";

  let md: string;
  if (!live) {
    md = renderReport({
      generated_at: new Date().toISOString(),
      batch: {
        items: [],
        pass_count: 0,
        fail_count: 0,
        error_count: 0,
        pass_rate: 0,
        mean_score: 0,
        total_latency_ms: 0,
      },
      notes:
        "_Stub report — generated without RUN_LIVE=1. Rerun with RUN_LIVE=1 to score the fixture set (min pass rate: " +
        (fixtures.min_pass_rate * 100).toFixed(0) +
        "%)._",
    });
  } else if (fixtures.items.length === 0) {
    md = renderReport({
      generated_at: new Date().toISOString(),
      batch: {
        items: [],
        pass_count: 0,
        fail_count: 0,
        error_count: 0,
        pass_rate: 0,
        mean_score: 0,
        total_latency_ms: 0,
      },
      min_pass_rate: fixtures.min_pass_rate,
      notes: "_Fixture set is empty — seed evals/ver-fixtures.json with real (parent, edited) pairs._",
    });
  } else {
    const batch = await scoreBatch(
      fixtures.items.map((i) => ({
        video_id: i.video_id,
        edit_description: i.edit_description,
        parent_video_id: i.parent_video_id,
        mask_id: i.mask_id,
        label: i.label,
      })),
    );

    const clip_extras: Record<string, ReportClipExtras> = {};
    if (!skipDiff) {
      for (const it of batch.items) {
        if (!it.ok || !it.parent_video_id) continue;
        try {
          const frame_diff = await computeFrameDiffByIds(
            it.parent_video_id,
            it.input.video_id,
            { n: 4 },
          );
          clip_extras[it.input.video_id] = { frame_diff };
        } catch (err) {
          console.warn(
            `[ver-report] frame-diff skipped for ${it.input.video_id}: ${err instanceof Error ? err.message : err}`,
          );
        }
      }
    }

    md = renderReport({
      generated_at: new Date().toISOString(),
      batch,
      min_pass_rate: fixtures.min_pass_rate,
      clip_extras,
    });
  }

  await mkdir(dirname(outPath), { recursive: true });
  await writeFile(outPath, md, "utf8");
  console.log(`[ver-report] wrote ${outPath} (${md.length} bytes, live=${live})`);
}

main().catch((err) => {
  console.error(`[ver-report] crash: ${err instanceof Error ? err.stack ?? err.message : String(err)}`);
  process.exit(2);
});
