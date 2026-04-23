import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { supabaseServer } from "@/lib/clients/supabase";
import type { Database } from "@/types/db";

// DB-4 — typed CRUD for `public.eval_runs` (EVAL track).
//
// Eval rows are append-only: the runner inserts one row per (tool, edit_class,
// clip) and the dashboard rolls them up. We surface a couple of focused
// readers so EVAL-3 can pull per-tool / per-class slices without writing
// raw SQL.

type Client = SupabaseClient<Database>;

export type EvalRunRow = Database["public"]["Tables"]["eval_runs"]["Row"];
export type EvalRunInsert =
  Database["public"]["Tables"]["eval_runs"]["Insert"];

export type RepoOptions = { client?: Client };

export type CreateEvalRunInput = {
  tool_name: string;
  clip_ref: string;
  edit_class?: string | null;
  manifest_ref?: string | null;
  job_id?: string | null;
  verify_score?: number | null;
  retried?: boolean;
  latency_ms?: number | null;
  cogs_usd?: number | null;
  notes?: string | null;
};

export async function createEvalRun(
  input: CreateEvalRunInput,
  opts: RepoOptions = {},
): Promise<EvalRunRow> {
  const sb = opts.client ?? supabaseServer();
  const payload: EvalRunInsert = {
    tool_name: input.tool_name,
    clip_ref: input.clip_ref,
    edit_class: input.edit_class ?? null,
    manifest_ref: input.manifest_ref ?? null,
    job_id: input.job_id ?? null,
    verify_score: input.verify_score ?? null,
    retried: input.retried ?? false,
    latency_ms: input.latency_ms ?? null,
    cogs_usd: input.cogs_usd ?? null,
    notes: input.notes ?? null,
  };
  const { data, error } = await sb
    .from("eval_runs")
    .insert(payload)
    .select()
    .single();
  if (error || !data) {
    throw new Error(`createEvalRun failed: ${error?.message ?? "no row returned"}`);
  }
  return data;
}

export async function getEvalRun(
  id: string,
  opts: RepoOptions = {},
): Promise<EvalRunRow | null> {
  const sb = opts.client ?? supabaseServer();
  const { data, error } = await sb
    .from("eval_runs")
    .select("*")
    .eq("id", id)
    .maybeSingle();
  if (error) throw new Error(`getEvalRun(${id}) failed: ${error.message}`);
  return data ?? null;
}

/**
 * Pull every run for a (tool_name, edit_class) slice, newest first. The
 * existing index `eval_runs_tool_class_idx` covers this exact pattern. Pass
 * a `null` editClass to ignore the second filter.
 */
export async function listByToolClass(
  toolName: string,
  editClass: string | null,
  opts: RepoOptions & { limit?: number } = {},
): Promise<EvalRunRow[]> {
  const sb = opts.client ?? supabaseServer();
  let q = sb
    .from("eval_runs")
    .select("*")
    .eq("tool_name", toolName)
    .order("created_at", { ascending: false });
  if (editClass !== null) q = q.eq("edit_class", editClass);
  if (opts.limit && opts.limit > 0) q = q.limit(opts.limit);
  const { data, error } = await q;
  if (error) {
    throw new Error(
      `eval_runs.listByToolClass(${toolName}, ${editClass}) failed: ${error.message}`,
    );
  }
  return data ?? [];
}

/** All runs attached to a single job (one job can score multiple clips). */
export async function listByJob(
  jobId: string,
  opts: RepoOptions = {},
): Promise<EvalRunRow[]> {
  const sb = opts.client ?? supabaseServer();
  const { data, error } = await sb
    .from("eval_runs")
    .select("*")
    .eq("job_id", jobId)
    .order("created_at", { ascending: true });
  if (error) {
    throw new Error(`eval_runs.listByJob(${jobId}) failed: ${error.message}`);
  }
  return data ?? [];
}
