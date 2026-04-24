// EVAL-5 — Week-3 recolor gate runner.
//
// Runs the 50-clip recolor eval end-to-end against the real KARD-7 pipeline,
// rolls up first-attempt % / post-retry % via lib/eval/dashboard, compares
// to the PRD §11 thresholds, and rewrites docs/gates/week3-recolor.md with
// a GO / NO-GO verdict + a full per-clip table.
//
// Usage:
//   RUN_LIVE=1 pnpm gates:week3-recolor
//
// Without --dry this spends real money — the runner refuses to fire unless
// RUN_LIVE=1 is set so an agent can't trigger a 50-clip live run by accident.
// Pass --dry to exercise the script end-to-end with the runner's deterministic
// dry dispatcher (useful for CI + first-time setup verification).
//
// Output:
//   docs/gates/week3-recolor.md   (verdict + per-clip table, overwrites)
//   docs/eval/edit_region-recolor-<ts>.csv   (raw from the shared runner)

import { readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

// Load .env.local — matches the eval CLI + other scripts in this repo.
try {
  const raw = readFileSync(join(process.cwd(), ".env.local"), "utf8");
  for (const line of raw.split("\n")) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
  }
} catch {
  console.warn("No .env.local found — relying on process env.");
}

import {
  loadManifestForClass,
  renderCsv,
  runEvalSet,
  type EvalClipResult,
  type EvalDispatchFn,
  type EvalToolOutcome,
} from "@/lib/eval/runner";
import { dashboardRows, rollup } from "@/lib/eval/dashboard";
import type { EvalRunRow } from "@/lib/repo/eval_runs";

// PRD §11 Week-3 gate targets. Treat these as hard floors — do NOT lower.
const TARGET_FIRST_ATTEMPT_RATE = 0.78;
const TARGET_POST_RETRY_RATE = 0.92;
const GATE_CLIP_COUNT = 50;

type GateFlags = {
  dry: boolean;
  limit?: number;
  manifestDir: string;
  outMdPath: string;
  outCsvPath?: string;
  videoIdOverride?: string;
};

async function main(): Promise<void> {
  const flags = parseArgs(process.argv.slice(2));

  if (!flags.dry && process.env.RUN_LIVE !== "1") {
    console.error(
      "Refusing to fire the Week-3 recolor gate without RUN_LIVE=1.\n" +
        "This runs 50 live KARD-7 pipelines on Replicate (~$50-100 at prototype scale).\n" +
        "Pass --dry to exercise the script without hitting Replicate.",
    );
    process.exit(2);
  }

  const { manifest, ref } = await loadManifestForClass(
    flags.manifestDir,
    "recolor",
  );
  console.log(
    `week3-recolor: loaded ${manifest.clips.length} clips from ${ref} (mode=${
      flags.dry ? "DRY" : "LIVE"
    })`,
  );

  if (!flags.dry && manifest.clips.length < GATE_CLIP_COUNT) {
    console.warn(
      `  ! manifest has ${manifest.clips.length} clips — PRD requires ${GATE_CLIP_COUNT} for the gate`,
    );
  }

  const dispatch: EvalDispatchFn = flags.dry
    ? makeDryDispatch()
    : await makeLiveDispatch(flags.videoIdOverride);

  const started = new Date();
  const results = await runEvalSet(manifest, ref, {
    toolName: "edit_region",
    editClass: "recolor",
    limit: flags.limit,
    dispatch,
    onProgress: (r, i, total) => {
      const num = String(i + 1).padStart(2, "0");
      const tag = r.ok ? "PASS" : "FAIL";
      console.log(
        `  [${num}/${total}] [${tag}] ${r.clip_id} score=${fmt(r.verify_score)} latency=${r.latency_ms}ms cogs=$${fmt(r.cogs_usd)}`,
      );
    },
  });
  const finished = new Date();

  // CSV — always write, regardless of verdict.
  const csvPath = flags.outCsvPath ?? defaultCsvPath(started);
  await mkdir(dirname(csvPath), { recursive: true });
  await writeFile(csvPath, renderCsv(results));
  console.log(`Wrote ${csvPath}`);

  // Gate verdict.
  const verdict = computeVerdict(results);
  const report = renderGateReport({
    verdict,
    results,
    started,
    finished,
    dry: flags.dry,
    manifestRef: ref,
    csvPath,
  });
  await mkdir(dirname(flags.outMdPath), { recursive: true });
  await writeFile(flags.outMdPath, report);
  console.log(`Wrote ${flags.outMdPath}`);

  const status = verdict.passed ? "✅ GO" : "❌ NO-GO";
  console.log(
    `\n${status}  first-attempt ${pct(verdict.firstAttemptRate)} (target ≥${pct(
      TARGET_FIRST_ATTEMPT_RATE,
    )}), post-retry ${pct(verdict.postRetryRate)} (target ≥${pct(TARGET_POST_RETRY_RATE)})`,
  );
  process.exit(verdict.passed ? 0 : 1);
}

// ---- verdict math ---------------------------------------------------------

type GateVerdict = {
  passed: boolean;
  total: number;
  firstAttemptPass: number;
  postRetryPass: number;
  firstAttemptRate: number;
  postRetryRate: number;
  firstAttemptOk: boolean;
  postRetryOk: boolean;
  failures: EvalClipResult[];
};

export function computeVerdict(results: EvalClipResult[]): GateVerdict {
  // Bridge the runner's EvalClipResult shape into the dashboard's EvalRunRow
  // shape so the same pass-rate math covers both runtimes.
  const rows = results.map<EvalRunRow>((r) => ({
    id: `synthetic-${r.clip_id}`,
    tool_name: r.tool_name,
    clip_ref: r.clip_id,
    edit_class: r.edit_class,
    manifest_ref: r.manifest_ref,
    job_id: r.job_id,
    verify_score: r.verify_score,
    retried: r.retried,
    latency_ms: r.latency_ms,
    cogs_usd: r.cogs_usd,
    notes: r.error,
    created_at: new Date().toISOString(),
  }));
  const r = rollup(rows);
  const firstOk = r.first_attempt_rate >= TARGET_FIRST_ATTEMPT_RATE;
  const postOk = r.post_retry_rate >= TARGET_POST_RETRY_RATE;
  return {
    passed: firstOk && postOk,
    total: r.total,
    firstAttemptPass: r.first_attempt_pass,
    postRetryPass: r.post_retry_pass,
    firstAttemptRate: r.first_attempt_rate,
    postRetryRate: r.post_retry_rate,
    firstAttemptOk: firstOk,
    postRetryOk: postOk,
    failures: results.filter((x) => !x.ok),
  };
}

// ---- report renderer ------------------------------------------------------

type RenderArgs = {
  verdict: GateVerdict;
  results: EvalClipResult[];
  started: Date;
  finished: Date;
  dry: boolean;
  manifestRef: string;
  csvPath: string;
};

export function renderGateReport(a: RenderArgs): string {
  const header = a.verdict.passed ? "✅ GO" : "❌ NO-GO";
  const dryBanner = a.dry
    ? "\n> ⚠️ **DRY RUN** — dispatcher stubs only. The PRD gate requires a live run.\n"
    : "";
  const elapsed = ((a.finished.getTime() - a.started.getTime()) / 1000).toFixed(1);
  const meanLatency = Math.round(
    a.results.reduce((s, r) => s + r.latency_ms, 0) /
      Math.max(1, a.results.length),
  );
  const totalCogs = a.results.reduce((s, r) => s + (r.cogs_usd ?? 0), 0);

  const rows = a.results
    .map((r, i) => {
      const num = String(i + 1).padStart(2, "0");
      return `| ${num} | \`${r.clip_id}\` | ${r.ok ? "✅" : "❌"} | ${fmt(
        r.verify_score,
      )} | ${r.retried ? "yes" : "no"} | ${r.latency_ms} | ${fmt(r.cogs_usd)} | ${
        r.error ?? ""
      } |`;
    })
    .join("\n");

  const failures = a.verdict.failures.length
    ? a.verdict.failures
        .map(
          (f) =>
            `- \`${f.clip_id}\` — ${f.error ?? "verify_score<4"} (verify=${fmt(f.verify_score)})`,
        )
        .join("\n")
    : "_none_";

  return `# Week-3 recolor gate

Run date: ${a.started.toISOString()}
Runtime: ${elapsed}s
Manifest: \`${a.manifestRef}\`
Raw CSV: \`${a.csvPath}\`
${dryBanner}
## Verdict

${header}

| Metric | Measured | Target | Pass |
|---|---|---|---|
| first-attempt pass rate | ${pct(a.verdict.firstAttemptRate)} | ≥ ${pct(TARGET_FIRST_ATTEMPT_RATE)} | ${a.verdict.firstAttemptOk ? "✅" : "❌"} |
| post-retry pass rate | ${pct(a.verdict.postRetryRate)} | ≥ ${pct(TARGET_POST_RETRY_RATE)} | ${a.verdict.postRetryOk ? "✅" : "❌"} |
| total clips | ${a.verdict.total} | ≥ ${GATE_CLIP_COUNT} | ${a.verdict.total >= GATE_CLIP_COUNT ? "✅" : "❌"} |

Pass criterion (PRD §11): first-attempt ≥ ${pct(TARGET_FIRST_ATTEMPT_RATE)}
AND post-retry ≥ ${pct(TARGET_POST_RETRY_RATE)}. Both must be green to
proceed to Week 4.

## Aggregate

- Mean latency: ${meanLatency} ms
- Total COGS: $${totalCogs.toFixed(2)}
- First-attempt passes: ${a.verdict.firstAttemptPass} / ${a.verdict.total}
- Post-retry passes: ${a.verdict.postRetryPass} / ${a.verdict.total}

## Failures

${failures}

## Per-clip

| # | clip | pass | verify_score | retried | latency_ms | cogs_usd | error |
|---|------|------|--------------|---------|------------|----------|-------|
${rows}

## Next steps

${a.verdict.passed ? "Gate green — proceed to Week 4 gate (EVAL-6)." : "Gate red — triage failures, iterate KARD-7, re-run. No Week 4 until this is green."}

## Reproduction

\`\`\`bash
RUN_LIVE=1 pnpm gates:week3-recolor
# Dry run (no Replicate calls, smoke the plumbing):
pnpm gates:week3-recolor --dry
\`\`\`
`;
}

// ---- dispatchers ----------------------------------------------------------

function makeDryDispatch(): EvalDispatchFn {
  return async ({ clip }) => {
    // Synthetic deterministic outcomes that exercise every CSV + verdict path
    // without spending on Replicate. Numbers chosen to land ABOVE the gate
    // thresholds so a dry run of the fixture set produces a GO verdict —
    // proves the pipeline is wired correctly.
    const n = Number.parseInt(clip.clip_id.slice(-3), 10) || 0;
    const fail = n % 17 === 0; // ~6% pure failure
    const retried = !fail && n % 7 === 0; // ~14% retry
    const outcome: EvalToolOutcome = {
      ok: !fail,
      job_id: null,
      verify_score: fail ? 2 : retried ? 4 : 5,
      retried,
      latency_ms: 45_000 + (n % 10) * 2_000,
      cogs_usd: 1.2 + (n % 4) * 0.1,
      error: fail ? "verification_failed_after_retry" : null,
    };
    return outcome;
  };
}

async function makeLiveDispatch(videoIdOverride?: string): Promise<EvalDispatchFn> {
  const kard = await import("@/lib/kard/edit-region");
  return async ({ clip }) => {
    const started = Date.now();
    const videoId = videoIdOverride ?? clip.source_video_id;
    const ctx = {
      project_id: "week3-gate",
      video_id: videoId,
      request_id: `week3-${clip.clip_id}`,
      job_id: `week3-${clip.clip_id}-${started}`,
      emitStage: async () => {},
    };
    try {
      const result = await kard.runEditRegion(
        {
          video_id: videoId,
          object_description: clip.object_description,
          instruction: clip.instruction,
          mode: "recolor",
          preserve: clip.preserve_region_description,
        },
        ctx,
      );
      return {
        ok: result.verify.verdict === "pass",
        job_id: ctx.job_id,
        verify_score: result.verify.score,
        retried: result.retried,
        latency_ms: result.elapsed_ms,
        cogs_usd: null,
        error:
          result.verify.verdict === "pass"
            ? null
            : `verdict=${result.verify.verdict} notes=${result.verify.notes}`,
      };
    } catch (err) {
      return {
        ok: false,
        job_id: ctx.job_id,
        verify_score: null,
        retried: false,
        latency_ms: Date.now() - started,
        cogs_usd: null,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  };
}

// ---- CLI ------------------------------------------------------------------

function parseArgs(argv: string[]): GateFlags {
  const flag = (name: string): string | undefined => {
    const i = argv.indexOf(name);
    return i === -1 ? undefined : argv[i + 1];
  };
  const hasFlag = (name: string) => argv.includes(name);

  const limitRaw = flag("--limit");
  return {
    dry: hasFlag("--dry"),
    limit: limitRaw ? Number.parseInt(limitRaw, 10) : undefined,
    manifestDir:
      flag("--manifest-dir") ?? resolve(process.cwd(), "fixtures/eval"),
    outMdPath:
      flag("--out") ?? resolve(process.cwd(), "docs/gates/week3-recolor.md"),
    outCsvPath: flag("--out-csv"),
    videoIdOverride: flag("--video-id"),
  };
}

function defaultCsvPath(started: Date): string {
  const ts = started.toISOString().replace(/[:.]/g, "-").slice(0, 19);
  return resolve(process.cwd(), `docs/eval/edit_region-recolor-${ts}.csv`);
}

// ---- formatting helpers ---------------------------------------------------

function fmt(n: number | null | undefined): string {
  if (n === null || n === undefined) return "—";
  if (typeof n === "number") return n.toFixed(2);
  return String(n);
}

function pct(x: number): string {
  return `${Math.round(x * 1000) / 10}%`;
}

// Expose for dashboard / future tooling. Also keeps the `dashboardRows`
// import live in case a future caller wants a per-class breakdown.
export { TARGET_FIRST_ATTEMPT_RATE, TARGET_POST_RETRY_RATE, GATE_CLIP_COUNT };
export const _internalDashboardRows = dashboardRows; // re-export for ad-hoc use

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
