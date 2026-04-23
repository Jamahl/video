// Narrow dispatcher-facing interface around lib/repo/jobs.ts.
//
// The dispatcher only needs four operations. Everything else (listing, bumping
// retry_count, stamping replicate_ids_json) stays in lib/repo/jobs.ts and is
// called directly by tools that need it. Wrapping in an interface here keeps
// the dispatcher testable without having to stub the full Supabase client.

import type { Json } from "@/types/db";
import type { JobStatus, LongJobMessage } from "@/lib/tools/types";
import * as jobsRepo from "@/lib/repo/jobs";
import { supabaseServer } from "@/lib/clients/supabase";

export type CreateJobInput = {
  project_id: string;
  video_id?: string;
  tool_name: string;
  params_json: Json;
  status?: JobStatus;
  parent_job_id?: string;
};

export type StatusPatch = {
  error?: string | null;
  output_url?: string | null;
  output_video_id?: string | null;
  trigger_run_id?: string | null;
  verify_score?: number | null;
  cogs_usd?: number | null;
};

export interface JobsRepo {
  create(input: CreateJobInput): Promise<{ id: string }>;
  appendStageLog(id: string, message: LongJobMessage): Promise<void>;
  updateStatus(id: string, status: JobStatus, patch?: StatusPatch): Promise<void>;
  setTriggerRunId(id: string, runId: string): Promise<void>;
  /** Bump retry_count + flip status to "retrying". Returns the new count. */
  incrementRetry(id: string): Promise<number>;
  /**
   * Count in-flight jobs (status not in {succeeded, failed}). When
   * `toolNames` is provided, only those tool_name rows are counted.
   * Dispatch uses this to enforce the long-job concurrency cap (ORC-8).
   */
  countActive(toolNames?: string[]): Promise<number>;
  getStageLogs(id: string): Promise<LongJobMessage[]>;
}

// ------------------------------------------------------------------------
// Default implementation — thin adapter over lib/repo/jobs.ts (DB-4).
// started_at / finished_at auto-stamps happen inside DB-4; the dispatcher
// only sends status + outcome patch fields.
// ------------------------------------------------------------------------

export function repoJobsRepo(): JobsRepo {
  return {
    async create(input) {
      const row = await jobsRepo.createJob({
        project_id: input.project_id,
        tool_name: input.tool_name,
        video_id: input.video_id ?? null,
        params_json: input.params_json,
        status: input.status ?? "queued",
        parent_job_id: input.parent_job_id ?? null,
      });
      return { id: row.id };
    },
    async appendStageLog(id, message) {
      await jobsRepo.appendStageLog(id, message);
    },
    async updateStatus(id, status, patch = {}) {
      if (patch.trigger_run_id !== undefined && patch.trigger_run_id !== null) {
        await jobsRepo.setTriggerRunId(id, patch.trigger_run_id);
      }
      await jobsRepo.updateStatus(id, status, {
        error: patch.error ?? undefined,
        output_url: patch.output_url ?? undefined,
        output_video_id: patch.output_video_id ?? undefined,
        verify_score: patch.verify_score ?? undefined,
        cogs_usd: patch.cogs_usd ?? undefined,
      });
    },
    async setTriggerRunId(id, runId) {
      await jobsRepo.setTriggerRunId(id, runId);
    },
    async incrementRetry(id) {
      const row = await jobsRepo.incrementRetry(id);
      return row.retry_count;
    },
    async countActive(toolNames) {
      const sb = supabaseServer();
      let q = sb
        .from("jobs")
        .select("id", { count: "exact", head: true })
        .not("status", "in", "(succeeded,failed)");
      if (toolNames && toolNames.length > 0) {
        q = q.in("tool_name", toolNames);
      }
      const { count, error } = await q;
      if (error) {
        throw new Error(`jobs.countActive failed: ${error.message}`);
      }
      return count ?? 0;
    },
    async getStageLogs(id) {
      const row = await jobsRepo.getJob(id);
      if (!row) return [];
      return Array.isArray(row.stage_logs_json)
        ? (row.stage_logs_json as unknown as LongJobMessage[])
        : [];
    },
  };
}

// ------------------------------------------------------------------------
// In-memory implementation for dispatcher tests + smoke loops.
// ------------------------------------------------------------------------

type MemoryRow = {
  id: string;
  project_id: string;
  video_id?: string;
  tool_name: string;
  params_json: Json;
  status: JobStatus;
  stage_logs_json: LongJobMessage[];
  patch: StatusPatch;
  parent_job_id?: string;
  trigger_run_id?: string;
  retry_count: number;
  started_at?: string;
  finished_at?: string;
};

export class InMemoryJobsRepo implements JobsRepo {
  private rows = new Map<string, MemoryRow>();
  private counter = 0;

  list(): MemoryRow[] {
    return Array.from(this.rows.values());
  }

  get(id: string): MemoryRow | undefined {
    return this.rows.get(id);
  }

  async create(input: CreateJobInput) {
    const id = `job_${++this.counter}_${Date.now().toString(36)}`;
    this.rows.set(id, {
      id,
      project_id: input.project_id,
      video_id: input.video_id,
      tool_name: input.tool_name,
      params_json: input.params_json,
      status: input.status ?? "queued",
      stage_logs_json: [],
      patch: {},
      parent_job_id: input.parent_job_id,
      retry_count: 0,
    });
    return { id };
  }

  async appendStageLog(id: string, message: LongJobMessage) {
    const row = this.rows.get(id);
    if (!row) throw new Error(`no such job ${id}`);
    row.stage_logs_json.push(message);
  }

  async updateStatus(id: string, status: JobStatus, patch: StatusPatch = {}) {
    const row = this.rows.get(id);
    if (!row) throw new Error(`no such job ${id}`);
    // Mirror DB-4's auto-stamp behavior so tests see consistent fields.
    if (row.status === "queued" && status !== "queued" && !row.started_at) {
      row.started_at = new Date().toISOString();
    }
    const TERMINAL = new Set<JobStatus>(["succeeded", "failed"]);
    if (TERMINAL.has(status) && !row.finished_at) {
      row.finished_at = new Date().toISOString();
    }
    row.status = status;
    row.patch = { ...row.patch, ...patch };
  }

  async setTriggerRunId(id: string, runId: string) {
    const row = this.rows.get(id);
    if (!row) throw new Error(`no such job ${id}`);
    row.trigger_run_id = runId;
  }

  async incrementRetry(id: string) {
    const row = this.rows.get(id);
    if (!row) throw new Error(`no such job ${id}`);
    row.retry_count += 1;
    row.status = "retrying";
    return row.retry_count;
  }

  async countActive(toolNames?: string[]) {
    const filter = toolNames && toolNames.length > 0 ? new Set(toolNames) : null;
    let count = 0;
    for (const row of this.rows.values()) {
      if (row.status === "succeeded" || row.status === "failed") continue;
      if (filter && !filter.has(row.tool_name)) continue;
      count++;
    }
    return count;
  }

  async getStageLogs(id: string) {
    const row = this.rows.get(id);
    if (!row) throw new Error(`no such job ${id}`);
    return [...row.stage_logs_json];
  }
}
