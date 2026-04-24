// EVAL-2 — CLI runner.
//
// Usage:
//   pnpm eval --tool edit_region --class recolor [--limit 10] [--live] [--no-db]
//
// Flags:
//   --tool <name>       Tool to exercise. Supported: edit_region (KARD-7).
//   --class <class>     One of recolor | remove | insert.
//   --limit <n>         Cap the clip count. Default: full manifest.
//   --live              Run the real KARD-7 pipeline against Replicate + OpenAI.
//                       Without this flag, the runner records dry outcomes so
//                       the CSV + eval_runs plumbing is exercised without cost.
//   --no-db             Skip Supabase `eval_runs` inserts — CSV only.
//   --manifest-dir      Override the fixture dir. Default fixtures/eval.
//   --out               Override the CSV output path. Default
//                       docs/eval/<tool>-<class>-<YYYYMMDD-HHmmss>.csv.
//
// Output:
//   - CSV to the path above.
//   - One eval_runs row per clip (when --no-db not set AND Supabase reachable).
//   - A stdout summary table with first-attempt % / post-retry % / mean score.

import { readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

// Load .env.local the same way smoke-clients + intel harnesses do.
try {
  const raw = readFileSync(join(process.cwd(), ".env.local"), "utf8");
  for (const line of raw.split("\n")) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
  }
} catch {
  console.warn("No .env.local found — relying on process env.");
}

import { EDIT_CLASSES, type EditClass } from "@/lib/eval/types";
import {
  loadManifestForClass,
  renderCsv,
  runEvalSet,
  summarize,
  type EvalDispatchFn,
  type EvalToolOutcome,
} from "@/lib/eval/runner";

const SUPPORTED_TOOLS = ["edit_region"] as const;
type SupportedTool = (typeof SUPPORTED_TOOLS)[number];

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));

  const manifestDir = args.manifestDir ?? resolve(process.cwd(), "fixtures/eval");
  const { manifest, ref } = await loadManifestForClass(manifestDir, args.editClass);

  const outPath =
    args.out ?? defaultOutPath(args.tool, args.editClass);

  const dispatch: EvalDispatchFn = args.live
    ? await makeLiveDispatch(args.tool)
    : makeDryDispatch(args.tool);

  console.log(
    `eval: tool=${args.tool} class=${args.editClass} clips=${
      args.limit ?? manifest.clips.length
    } mode=${args.live ? "LIVE" : "DRY"}`,
  );

  const results = await runEvalSet(manifest, ref, {
    toolName: args.tool,
    editClass: args.editClass,
    limit: args.limit,
    dispatch,
    onProgress: (r, i, total) => {
      const num = String(i + 1).padStart(2, "0");
      const tag = r.ok ? "PASS" : "FAIL";
      console.log(
        `  [${num}/${total}] [${tag}] ${r.clip_id} score=${fmt(r.verify_score)} latency=${r.latency_ms}ms cogs=$${fmt(r.cogs_usd)}${r.error ? "  err=" + r.error : ""}`,
      );
    },
  });

  // 1) CSV
  await mkdir(dirname(outPath), { recursive: true });
  await writeFile(outPath, renderCsv(results));
  console.log(`Wrote ${outPath}`);

  // 2) eval_runs inserts (best-effort — survives a missing service role).
  if (!args.noDb) {
    try {
      const { createEvalRun } = await import("@/lib/repo/eval_runs");
      let inserted = 0;
      for (const r of results) {
        try {
          await createEvalRun({
            tool_name: r.tool_name,
            clip_ref: r.clip_id,
            edit_class: r.edit_class,
            manifest_ref: r.manifest_ref,
            job_id: r.job_id,
            verify_score: r.verify_score,
            retried: r.retried,
            latency_ms: r.latency_ms,
            cogs_usd: r.cogs_usd,
            notes: r.error ?? null,
          });
          inserted++;
        } catch (err) {
          console.warn(
            `  ! eval_runs insert failed for ${r.clip_id}: ${
              err instanceof Error ? err.message : String(err)
            }`,
          );
        }
      }
      console.log(`Inserted ${inserted}/${results.length} eval_runs rows`);
    } catch (err) {
      console.warn(
        `Skipping eval_runs insert (repo import failed): ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  } else {
    console.log("Skipping eval_runs insert (--no-db)");
  }

  // 3) Summary.
  const s = summarize(results);
  const firstPct = pct(s.first_attempt_pass, s.total);
  const postPct = pct(s.post_retry_pass, s.total);
  console.log(
    `\nSummary: ${s.passed}/${s.total} passed (first-attempt ${firstPct}, post-retry ${postPct})`,
  );
  console.log(
    `         mean_verify=${fmt(s.mean_verify_score)} mean_latency=${Math.round(
      s.mean_latency_ms,
    )}ms total_cogs=$${s.total_cogs_usd.toFixed(2)}`,
  );
}

// ---- arg parsing -----------------------------------------------------------

type CliArgs = {
  tool: SupportedTool;
  editClass: EditClass;
  limit?: number;
  live: boolean;
  noDb: boolean;
  manifestDir?: string;
  out?: string;
};

function parseArgs(argv: string[]): CliArgs {
  const flag = (name: string): string | undefined => {
    const i = argv.indexOf(name);
    return i === -1 ? undefined : argv[i + 1];
  };
  const hasFlag = (name: string) => argv.includes(name);

  const tool = flag("--tool");
  if (!tool) exitUsage("--tool required");
  if (!(SUPPORTED_TOOLS as readonly string[]).includes(tool)) {
    exitUsage(`unsupported --tool ${tool} (supported: ${SUPPORTED_TOOLS.join(", ")})`);
  }

  const editClass = flag("--class");
  if (!editClass) exitUsage("--class required");
  if (!(EDIT_CLASSES as readonly string[]).includes(editClass)) {
    exitUsage(`unsupported --class ${editClass} (supported: ${EDIT_CLASSES.join(", ")})`);
  }

  const limit = flag("--limit");
  return {
    tool: tool as SupportedTool,
    editClass: editClass as EditClass,
    limit: limit ? Number.parseInt(limit, 10) : undefined,
    live: hasFlag("--live"),
    noDb: hasFlag("--no-db"),
    manifestDir: flag("--manifest-dir"),
    out: flag("--out"),
  };
}

function exitUsage(message: string): never {
  console.error(`eval: ${message}`);
  console.error(
    "Usage: pnpm eval --tool edit_region --class <recolor|remove|insert> [--limit N] [--live] [--no-db]",
  );
  process.exit(2);
}

function defaultOutPath(tool: string, editClass: EditClass): string {
  const ts = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  return resolve(process.cwd(), `docs/eval/${tool}-${editClass}-${ts}.csv`);
}

// ---- dispatchers -----------------------------------------------------------

function makeDryDispatch(toolName: string): EvalDispatchFn {
  return async ({ clip }) => {
    // Deterministic-ish outcomes: most pass on first attempt, a couple retry,
    // one fails — enough to exercise every CSV / eval_runs code path.
    const n = Number.parseInt(clip.clip_id.slice(-3), 10) || 0;
    const retried = n % 7 === 0;
    const fail = n % 13 === 0;
    const latency_ms = 1200 + (n % 5) * 400;
    const cogs_usd = Math.round((0.25 + (n % 3) * 0.1) * 100) / 100;
    const verify_score = fail ? 2 : retried ? 4 : 5;
    const outcome: EvalToolOutcome = {
      ok: !fail,
      // Dry runs don't create jobs rows — `job_id` is a UUID FK on
      // eval_runs so we have to pass null, not a synthetic string.
      job_id: null,
      verify_score,
      retried,
      latency_ms,
      cogs_usd,
      error: fail ? "verification_failed_after_retry" : null,
    };
    return outcome;
  };
}

async function makeLiveDispatch(toolName: SupportedTool): Promise<EvalDispatchFn> {
  // Lazy-import to avoid pulling server-only KARD modules when --live isn't used.
  const kard = await import("@/lib/kard/edit-region");

  if (toolName !== "edit_region") {
    throw new Error(`live dispatch not wired for tool=${toolName}`);
  }

  return async ({ clip }) => {
    const started = Date.now();
    const stageLog: string[] = [];
    const ctx = {
      project_id: "eval-project",
      video_id: clip.source_video_id,
      request_id: `eval-${clip.clip_id}`,
      job_id: `eval-${clip.clip_id}-${started}`,
      emitStage: async (stage: string) => {
        stageLog.push(stage);
      },
    };
    try {
      const result = await kard.runEditRegion(
        {
          video_id: clip.source_video_id,
          object_description: clip.object_description,
          instruction: clip.instruction,
          mode: clip.edit_class as "recolor" | "remove" | "insert",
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
        cogs_usd: null, // EVAL-4 wires COGS; until then, null.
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

// ---- formatting helpers ----------------------------------------------------

function fmt(n: number | null | undefined): string {
  if (n === null || n === undefined) return "—";
  return typeof n === "number" ? n.toFixed(2) : String(n);
}

function pct(num: number, denom: number): string {
  if (denom === 0) return "0%";
  return `${Math.round((num / denom) * 100)}%`;
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
