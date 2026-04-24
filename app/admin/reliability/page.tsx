import Link from "next/link";

import {
  bucketByToolClass,
  dashboardRows,
  type DashboardRow,
} from "@/lib/eval/dashboard";
import { listByToolClass, type EvalRunRow } from "@/lib/repo/eval_runs";
import { TOOLS, type ToolName } from "@/lib/tools/schemas";
import { cn } from "@/lib/utils";
import {
  verifyScoreHistogram,
  type HistogramBin,
} from "@/components/admin/reliability-histogram";

// FE-10 · /admin/reliability — per-tool / per-edit-class rollup.
// Reads eval_runs directly so we can compute both the rollup (via
// dashboardRows) and a verify_score histogram off the same raw rows.

export const dynamic = "force-dynamic";
export const metadata = { title: "Reliability · VideoCursor" };

const DEFAULT_TOOL: ToolName = "edit_region";
const TOOL_NAMES = Object.keys(TOOLS) as ToolName[];
const EDIT_CLASS_OPTIONS = [
  "",
  "recolor",
  "remove",
  "insert",
  "replace_background",
  "restyle",
] as const;

type SearchParams = Promise<{
  tool?: string;
  class?: string;
  manifest?: string;
  limit?: string;
}>;

export default async function ReliabilityPage({
  searchParams,
}: {
  searchParams: SearchParams;
}) {
  const sp = await searchParams;
  const tool = (sp.tool && TOOL_NAMES.includes(sp.tool as ToolName)
    ? sp.tool
    : DEFAULT_TOOL) as ToolName;
  const rawClass = typeof sp.class === "string" ? sp.class : "";
  const editClass = rawClass === "" ? null : rawClass;
  const manifestRef = typeof sp.manifest === "string" && sp.manifest.trim() !== "" ? sp.manifest.trim() : null;
  const limit = clampLimit(sp.limit);

  let rows: EvalRunRow[] = [];
  let loadError: string | null = null;
  try {
    rows = await listByToolClass(tool, editClass, { limit });
  } catch (err) {
    loadError = err instanceof Error ? err.message : String(err);
  }
  const filtered = manifestRef
    ? rows.filter((r) => r.manifest_ref === manifestRef)
    : rows;

  const dashboard = dashboardRows(filtered);
  const bucketsByTool = bucketByToolClass(filtered);

  return (
    <div className="min-h-dvh bg-background px-6 py-6 text-sm">
      <header className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold">Reliability</h1>
          <p className="text-xs text-muted-foreground">
            First-attempt and post-retry pass rates per tool / edit class,
            with a verify_score histogram. Pass threshold is verify_score ≥ 4
            (PRD §E.3.3).
          </p>
        </div>
        <Link
          href="/"
          className="text-xs text-muted-foreground underline hover:text-foreground"
        >
          ← workspace
        </Link>
      </header>

      <FiltersBar
        tool={tool}
        editClass={rawClass}
        manifest={manifestRef ?? ""}
        limit={limit}
      />

      {loadError ? (
        <div
          className="mt-6 rounded-md border border-destructive/40 bg-destructive/10 px-4 py-3 text-destructive"
          data-region="reliability-load-error"
        >
          Failed to load eval_runs: {loadError}
        </div>
      ) : null}

      <div className="mt-6 rounded-md border border-border overflow-hidden" data-region="reliability-table">
        <table className="w-full text-xs">
          <thead className="bg-muted/40 text-[11px] uppercase tracking-wide text-muted-foreground">
            <tr>
              <Th>Tool</Th>
              <Th>Edit class</Th>
              <Th className="text-right">Runs</Th>
              <Th className="text-right">1st-attempt</Th>
              <Th className="text-right">Post-retry</Th>
              <Th className="text-right">Retried</Th>
              <Th className="text-right">verify mean</Th>
              <Th className="text-right">latency p50</Th>
              <Th className="text-right">latency p95</Th>
              <Th className="text-right">COGS total</Th>
              <Th>verify histogram</Th>
            </tr>
          </thead>
          <tbody>
            {dashboard.length === 0 ? (
              <tr>
                <td
                  colSpan={11}
                  className="px-4 py-10 text-center text-muted-foreground"
                >
                  No eval runs match this filter yet.
                </td>
              </tr>
            ) : (
              dashboard.map((row) => {
                const bucketRows =
                  bucketsByTool
                    .get(row.tool_name)
                    ?.get(row.edit_class ?? "(none)") ?? [];
                const histogram = verifyScoreHistogram(bucketRows);
                return (
                  <Row key={`${row.tool_name}:${row.edit_class ?? ""}`} row={row} histogram={histogram} />
                );
              })
            )}
          </tbody>
        </table>
      </div>

      <p className="mt-3 text-[11px] text-muted-foreground">
        {filtered.length} row{filtered.length === 1 ? "" : "s"} from{" "}
        <code>eval_runs</code> (limit {limit}
        {manifestRef ? (
          <>
            , manifest <code>{manifestRef}</code>
          </>
        ) : null}
        ).
      </p>
    </div>
  );
}

function FiltersBar({
  tool,
  editClass,
  manifest,
  limit,
}: {
  tool: ToolName;
  editClass: string;
  manifest: string;
  limit: number;
}) {
  return (
    <form
      method="get"
      className="flex flex-wrap items-end gap-3 rounded-md border border-border bg-card p-3 text-xs"
      data-region="reliability-filters"
    >
      <Field label="Tool">
        <select
          name="tool"
          defaultValue={tool}
          className="h-8 rounded-md border border-input bg-background px-2"
        >
          {TOOL_NAMES.map((t) => (
            <option key={t} value={t}>
              {t}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Edit class">
        <select
          name="class"
          defaultValue={editClass}
          className="h-8 rounded-md border border-input bg-background px-2"
        >
          {EDIT_CLASS_OPTIONS.map((c) => (
            <option key={c || "all"} value={c}>
              {c || "(any)"}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Manifest ref">
        <input
          type="text"
          name="manifest"
          defaultValue={manifest}
          placeholder="evals/manifest.json"
          className="h-8 w-64 rounded-md border border-input bg-background px-2"
        />
      </Field>
      <Field label="Limit">
        <input
          type="number"
          name="limit"
          defaultValue={limit}
          min={1}
          max={5000}
          className="h-8 w-24 rounded-md border border-input bg-background px-2"
        />
      </Field>
      <button
        type="submit"
        className="h-8 rounded-md bg-primary px-3 text-primary-foreground hover:bg-primary/90"
      >
        Apply
      </button>
    </form>
  );
}

function Field({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <label className="flex flex-col gap-1">
      <span className="text-[10px] uppercase tracking-wide text-muted-foreground">
        {label}
      </span>
      {children}
    </label>
  );
}

function Row({ row, histogram }: { row: DashboardRow; histogram: HistogramBin[] }) {
  return (
    <tr className="border-t border-border/60" data-region="reliability-row">
      <Td className="font-mono">{row.tool_name}</Td>
      <Td className="text-muted-foreground">{row.edit_class ?? "—"}</Td>
      <Td className="text-right tabular-nums">{row.total}</Td>
      <Td className="text-right tabular-nums">
        <RateCell rate={row.first_attempt_rate} pass={row.first_attempt_pass} total={row.total} />
      </Td>
      <Td className="text-right tabular-nums">
        <RateCell rate={row.post_retry_rate} pass={row.post_retry_pass} total={row.total} />
      </Td>
      <Td className="text-right tabular-nums">{row.retried}</Td>
      <Td className="text-right tabular-nums">
        {fmtScore(row.verify_score.mean)}
        <span className="ml-1 text-[10px] text-muted-foreground">
          ({fmtScore(row.verify_score.min)}…{fmtScore(row.verify_score.max)})
        </span>
      </Td>
      <Td className="text-right tabular-nums">{fmtMs(row.latency_ms.p50)}</Td>
      <Td className="text-right tabular-nums">{fmtMs(row.latency_ms.p95)}</Td>
      <Td className="text-right tabular-nums">${row.cogs_usd.total.toFixed(2)}</Td>
      <Td>
        <HistogramBar bins={histogram} />
      </Td>
    </tr>
  );
}

function RateCell({
  rate,
  pass,
  total,
}: {
  rate: number;
  pass: number;
  total: number;
}) {
  const pct = Math.round(rate * 100);
  const ok = pct >= 80;
  const warn = pct >= 60 && pct < 80;
  return (
    <span
      className={cn(
        "inline-flex items-baseline gap-1",
        ok && "text-emerald-600 dark:text-emerald-400",
        warn && "text-amber-600 dark:text-amber-400",
        !ok && !warn && total > 0 && "text-destructive",
      )}
    >
      <span>{pct}%</span>
      <span className="text-[10px] text-muted-foreground">
        ({pass}/{total})
      </span>
    </span>
  );
}

function HistogramBar({ bins }: { bins: HistogramBin[] }) {
  const total = bins.reduce((s, b) => s + b.count, 0) || 1;
  return (
    <div className="flex items-end gap-0.5" data-region="verify-histogram">
      {bins.map((b) => {
        const pct = (b.count / total) * 100;
        const passBin = b.min >= 4;
        return (
          <div
            key={b.label}
            className="flex flex-col items-center gap-0.5"
            title={`${b.label}: ${b.count} runs`}
          >
            <div
              className={cn(
                "w-4 rounded-sm",
                passBin
                  ? "bg-emerald-500/70"
                  : b.label === "missing"
                    ? "bg-muted-foreground/30"
                    : "bg-muted-foreground/60",
              )}
              style={{ height: `${Math.max(2, Math.round(pct * 0.4))}px` }}
              data-bin={b.label}
              data-count={b.count}
            />
            <span className="font-mono text-[9px] text-muted-foreground">
              {b.count}
            </span>
          </div>
        );
      })}
    </div>
  );
}

function Th({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <th className={cn("px-3 py-2 font-medium", className)}>{children}</th>
  );
}

function Td({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return <td className={cn("px-3 py-2 align-top", className)}>{children}</td>;
}

function fmtScore(v: number | null): string {
  return v === null ? "—" : v.toFixed(2);
}

function fmtMs(v: number): string {
  if (!Number.isFinite(v) || v === 0) return "—";
  if (v < 1_000) return `${v} ms`;
  return `${(v / 1000).toFixed(1)} s`;
}

function clampLimit(v: string | undefined): number {
  const n = v ? Number(v) : 500;
  if (!Number.isFinite(n) || n <= 0) return 500;
  return Math.min(5000, Math.max(1, Math.floor(n)));
}
