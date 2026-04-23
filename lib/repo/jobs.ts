import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { supabaseServer } from "@/lib/clients/supabase";
import type { Database, Json } from "@/types/db";
import {
  TERMINAL_JOB_STATUSES,
  type JobStatus,
  type LongJobMessage,
} from "@/lib/tools/types";

// DB-4 — typed CRUD for `public.jobs`.
//
// This module is the single write path for the jobs row. The dispatcher
// (ORC-3) and long-job Trigger.dev task (ORC-4) BOTH go through these
// helpers — do not reach into supabase.from("jobs") elsewhere.
//
// Design notes
// - All writes use the server (service-role) client so they bypass RLS.
// - stage_logs_json is treated as an append-only log of LongJobMessage blobs;
//   appendStageLog reads-modifies-writes (no RLS contention — single writer
//   per job in the dispatcher/Trigger worker pair).
// - updateStatus auto-stamps started_at the first time the job leaves
//   `queued`, and finished_at when transitioning to a terminal status.
// - Errors from supabase-js are thrown verbatim (wrapped with context); the
//   caller (dispatcher / task) decides how to surface.

type JobsClient = SupabaseClient<Database>;

export type JobRow = Database["public"]["Tables"]["jobs"]["Row"];
export type JobInsert = Database["public"]["Tables"]["jobs"]["Insert"];
export type JobUpdate = Database["public"]["Tables"]["jobs"]["Update"];

export type RepoOptions = {
  /** Optional client override (tests). Defaults to supabaseServer(). */
  client?: JobsClient;
};

// --- Create -------------------------------------------------------------

export type CreateJobInput = {
  project_id: string;
  tool_name: string;
  video_id?: string | null;
  params_json?: Json;
  parent_job_id?: string | null;
  trigger_run_id?: string | null;
  status?: JobStatus;
};

/**
 * Insert a new job row. Returns the created row. Throws on Supabase error.
 *
 * Defaults: status = "queued", params_json = {}, stage_logs_json = [],
 * replicate_ids_json = [], retry_count = 0.
 */
export async function createJob(
  input: CreateJobInput,
  opts: RepoOptions = {},
): Promise<JobRow> {
  const sb = opts.client ?? supabaseServer();
  const payload: JobInsert = {
    project_id: input.project_id,
    tool_name: input.tool_name,
    video_id: input.video_id ?? null,
    params_json: input.params_json ?? {},
    parent_job_id: input.parent_job_id ?? null,
    trigger_run_id: input.trigger_run_id ?? null,
    status: input.status ?? "queued",
  };
  const { data, error } = await sb
    .from("jobs")
    .insert(payload)
    .select()
    .single();
  if (error || !data) {
    throw new Error(`createJob failed: ${error?.message ?? "no row returned"}`);
  }
  return data;
}

// --- Read ---------------------------------------------------------------

/** Fetch a job by id. Returns null if not found. */
export async function getJob(
  id: string,
  opts: RepoOptions = {},
): Promise<JobRow | null> {
  const sb = opts.client ?? supabaseServer();
  const { data, error } = await sb
    .from("jobs")
    .select("*")
    .eq("id", id)
    .maybeSingle();
  if (error) throw new Error(`getJob(${id}) failed: ${error.message}`);
  return data ?? null;
}

/** List jobs for a project, newest first. */
export async function listByProject(
  projectId: string,
  opts: RepoOptions & { limit?: number } = {},
): Promise<JobRow[]> {
  const sb = opts.client ?? supabaseServer();
  let q = sb
    .from("jobs")
    .select("*")
    .eq("project_id", projectId)
    .order("created_at", { ascending: false });
  if (opts.limit && opts.limit > 0) q = q.limit(opts.limit);
  const { data, error } = await q;
  if (error) {
    throw new Error(`jobs.listByProject(${projectId}) failed: ${error.message}`);
  }
  return data ?? [];
}

// --- Update -------------------------------------------------------------

export type UpdateStatusInput = {
  /** Error message; only persisted when status is "failed". */
  error?: string | null;
  /** Final output video id when status is "succeeded". */
  output_video_id?: string | null;
  /** Final signed or supabase:// output URL when status is "succeeded". */
  output_url?: string | null;
  /** Optional verify_score set at terminal status. */
  verify_score?: number | null;
  /** Optional COGS in USD set at terminal status. */
  cogs_usd?: number | null;
};

/**
 * Update a job's top-level status. Auto-stamps:
 *  - started_at on the first transition out of "queued".
 *  - finished_at on any transition to a terminal status.
 *
 * The function reads the current row once to decide the timestamp writes,
 * then issues a single UPDATE — dispatcher-side contention is handled by
 * the fact that each job has a single writer.
 */
export async function updateStatus(
  id: string,
  status: JobStatus,
  patch: UpdateStatusInput = {},
  opts: RepoOptions = {},
): Promise<JobRow> {
  const sb = opts.client ?? supabaseServer();
  const current = await getJob(id, { client: sb });
  if (!current) throw new Error(`updateStatus(${id}): job not found`);

  const update: JobUpdate = { status };
  if (current.status === "queued" && status !== "queued" && !current.started_at) {
    update.started_at = new Date().toISOString();
  }
  if (TERMINAL_JOB_STATUSES.has(status) && !current.finished_at) {
    update.finished_at = new Date().toISOString();
  }
  if (patch.error !== undefined) update.error = patch.error;
  if (patch.output_video_id !== undefined) update.output_video_id = patch.output_video_id;
  if (patch.output_url !== undefined) update.output_url = patch.output_url;
  if (patch.verify_score !== undefined) update.verify_score = patch.verify_score;
  if (patch.cogs_usd !== undefined) update.cogs_usd = patch.cogs_usd;

  const { data, error } = await sb
    .from("jobs")
    .update(update)
    .eq("id", id)
    .select()
    .single();
  if (error || !data) {
    throw new Error(`updateStatus(${id}) failed: ${error?.message ?? "no row returned"}`);
  }
  return data;
}

/**
 * Append a single LongJobMessage to stage_logs_json.
 *
 * Read-modify-write pattern: we fetch the existing array, push the new
 * message, and write back. Each job has a single writer (dispatcher or
 * Trigger worker), so there is no in-process race; across restarts, the
 * worst case is a duplicated stage event — which the FE already tolerates
 * because events are idempotent by (job_id, event, ts).
 */
export async function appendStageLog(
  id: string,
  msg: LongJobMessage,
  opts: RepoOptions = {},
): Promise<JobRow> {
  const sb = opts.client ?? supabaseServer();
  const current = await getJob(id, { client: sb });
  if (!current) throw new Error(`appendStageLog(${id}): job not found`);

  const stamped: LongJobMessage = {
    ...msg,
    job_id: msg.job_id || id,
    ts: msg.ts ?? new Date().toISOString(),
  };
  const existing = Array.isArray(current.stage_logs_json)
    ? (current.stage_logs_json as unknown as LongJobMessage[])
    : [];
  const next = [...existing, stamped] as unknown as Json;

  const { data, error } = await sb
    .from("jobs")
    .update({ stage_logs_json: next })
    .eq("id", id)
    .select()
    .single();
  if (error || !data) {
    throw new Error(`appendStageLog(${id}) failed: ${error?.message ?? "no row returned"}`);
  }
  return data;
}

/**
 * Record a Replicate prediction id on the job so COGS reconciliation (EVAL-4)
 * can link Supabase rows back to Replicate billing records.
 */
export async function appendReplicateId(
  id: string,
  replicateId: string,
  opts: RepoOptions = {},
): Promise<JobRow> {
  const sb = opts.client ?? supabaseServer();
  const current = await getJob(id, { client: sb });
  if (!current) throw new Error(`appendReplicateId(${id}): job not found`);
  const existing = Array.isArray(current.replicate_ids_json)
    ? (current.replicate_ids_json as unknown as string[])
    : [];
  const next = [...existing, replicateId] as unknown as Json;
  const { data, error } = await sb
    .from("jobs")
    .update({ replicate_ids_json: next })
    .eq("id", id)
    .select()
    .single();
  if (error || !data) {
    throw new Error(`appendReplicateId(${id}) failed: ${error?.message ?? "no row returned"}`);
  }
  return data;
}

/**
 * Bump retry_count and (optionally) flip status back to "retrying". Used by
 * the retry loop in ORC-3 / VER-2.
 */
export async function incrementRetry(
  id: string,
  opts: RepoOptions = {},
): Promise<JobRow> {
  const sb = opts.client ?? supabaseServer();
  const current = await getJob(id, { client: sb });
  if (!current) throw new Error(`incrementRetry(${id}): job not found`);
  const { data, error } = await sb
    .from("jobs")
    .update({ retry_count: current.retry_count + 1, status: "retrying" })
    .eq("id", id)
    .select()
    .single();
  if (error || !data) {
    throw new Error(`incrementRetry(${id}) failed: ${error?.message ?? "no row returned"}`);
  }
  return data;
}

/**
 * Persist the Trigger.dev run id on a job once the handler enqueues it.
 * Split from createJob because the run id is usually unknown at insert time.
 */
export async function setTriggerRunId(
  id: string,
  runId: string,
  opts: RepoOptions = {},
): Promise<JobRow> {
  const sb = opts.client ?? supabaseServer();
  const { data, error } = await sb
    .from("jobs")
    .update({ trigger_run_id: runId })
    .eq("id", id)
    .select()
    .single();
  if (error || !data) {
    throw new Error(`setTriggerRunId(${id}) failed: ${error?.message ?? "no row returned"}`);
  }
  return data;
}
