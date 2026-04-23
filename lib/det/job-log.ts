// DET job-log helper.
// Wraps "append a LongJobMessage to jobs.stage_logs_json + roll status" so
// DET handlers (DET-1..DET-11) emit the canonical stream the dispatcher and
// FE expect. Read-modify-write: fine for prototype single-tenant use; if
// contention ever matters swap for an rpc with jsonb_array_append.

import {
  JOB_STATUS,
  type JobStatus,
  type LongJobEvent,
  type LongJobMessage,
} from "@/lib/tools/types";
import { supabaseServer } from "@/lib/clients/supabase";
import type { Database } from "@/types/db";

type JobsUpdate = Database["public"]["Tables"]["jobs"]["Update"];

const JOB_STATUS_SET = new Set<string>(JOB_STATUS);

export type JobLogEmitter = (msg: LongJobMessage) => Promise<void>;

/**
 * Build an emitter bound to a jobs row. Each emit:
 *   - appends the message to stage_logs_json
 *   - maps the event → jobs.status (started→running, stage→stage, failed/completed→terminal)
 *   - updates started_at / finished_at when those transitions happen
 *
 * If the update fails (row gone, RLS, etc.) the error is swallowed and logged
 * to stderr — losing a stream event must never kill the tool run.
 */
export function jobLogEmitter(params: {
  job_id: string;
  tool_name: string;
}): JobLogEmitter {
  const { job_id, tool_name } = params;
  return async (msg: LongJobMessage) => {
    try {
      const supa = supabaseServer();
      const { data, error } = await supa
        .from("jobs")
        .select("stage_logs_json,status,started_at")
        .eq("id", job_id)
        .single();
      if (error || !data) return;

      const existing = Array.isArray(data.stage_logs_json) ? data.stage_logs_json : [];
      const entry: LongJobMessage = {
        ...msg,
        job_id,
        tool_name,
        ts: msg.ts ?? new Date().toISOString(),
      };

      // LongJobMessage.payload widens to Record<string, unknown>; the DB
      // type is strict Json. Downstream only reads these as Json blobs.
      const patch: JobsUpdate = {
        stage_logs_json: [...existing, entry] as JobsUpdate["stage_logs_json"],
      };

      const nextStatus = nextJobStatus(msg.event, msg.stage);
      if (nextStatus) patch.status = nextStatus;
      if (msg.event === "started" && !data.started_at) patch.started_at = entry.ts;
      if (msg.event === "completed" || msg.event === "failed") {
        patch.finished_at = entry.ts;
      }

      const { error: upErr } = await supa.from("jobs").update(patch).eq("id", job_id);
      if (upErr) {
        console.warn("[jobLogEmitter] update failed:", upErr.message);
      }
    } catch (err) {
      console.warn("[jobLogEmitter] unexpected error:", err);
    }
  };
}

function nextJobStatus(event: LongJobEvent, stage?: string): JobStatus | null {
  if (event === "started") return "running";
  if (event === "completed") return "succeeded";
  if (event === "failed") return "failed";
  if (event === "retrying") return "retrying";
  if (event === "stage" && stage && JOB_STATUS_SET.has(stage)) {
    return stage as JobStatus;
  }
  return null;
}
