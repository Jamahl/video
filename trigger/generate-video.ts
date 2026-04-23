// Trigger.dev wrapper for generate_video (GEN-1). ORC-4 will replace the
// bespoke emit + job-row maintenance here with its generic long-job runtime.
// Until then, this task:
//   - receives {job_id, project_id, params} from the dispatcher stub
//   - appends every LongJobMessage to jobs.stage_logs_json
//   - mirrors stage names onto jobs.status
//   - broadcasts to the Supabase Realtime channel job:{id}
//   - marks the job succeeded/failed at end

import { task } from "@trigger.dev/sdk";
import { supabaseServer } from "@/lib/clients/supabase";
import { generateVideoHandler } from "@/lib/tools/handlers/generate-video";
import type {
  GenerateVideoInput,
  GenerateVideoOutput,
} from "@/lib/tools/handlers/generate-video";
import type { LongToolContext, LongToolEmit } from "@/lib/tools/handler-types";
import { JOB_STATUS, jobChannel, type JobStatus, type LongJobMessage } from "@/lib/tools/types";
import type { Json, TablesUpdate } from "@/types/db";

type Payload = {
  job_id: string;
  project_id: string;
  params: GenerateVideoInput;
};

export const generateVideoTask = task({
  id: "generate-video",
  maxDuration: 600,
  run: async (payload: Payload): Promise<GenerateVideoOutput> => {
    const { job_id, project_id, params } = payload;
    const emit = makeDbEmit(job_id, "generate_video");
    const ctx: LongToolContext = {
      job_id,
      project_id,
      tool_name: "generate_video",
      emit,
    };
    try {
      const result = await generateVideoHandler(params, ctx);
      await markJob(job_id, "succeeded", {
        output_video_id: result.video_id,
        output_url: result.video_url,
        cogs_usd: result.cogs_usd,
      });
      return result;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      await emit({
        event: "failed",
        message,
        payload: { error: message },
      });
      await markJob(job_id, "failed", { error: message });
      throw err;
    }
  },
});

// --- emit + job-row maintenance ---
// ORC-4 scope: replace this with a generic writer + broadcast. Race is safe
// as long as one task writes to one job at a time (the dispatcher guarantees
// it by keying off job_id).

const JOB_STATUS_SET = new Set<string>(JOB_STATUS);

function makeDbEmit(jobId: string, toolName: string): LongToolEmit {
  return async (msg) => {
    const full: LongJobMessage = {
      job_id: jobId,
      tool_name: toolName,
      ts: new Date().toISOString(),
      ...msg,
    };
    const supa = supabaseServer();

    const { data: row, error: readErr } = await supa
      .from("jobs")
      .select("stage_logs_json")
      .eq("id", jobId)
      .single();
    if (readErr) throw new Error(`emit_read_failed: ${readErr.message}`);

    const logs: Json[] = Array.isArray(row?.stage_logs_json)
      ? (row!.stage_logs_json as Json[])
      : [];
    logs.push(full as unknown as Json);

    const statusUpdate = statusFromMessage(full);
    const update: TablesUpdate<"jobs"> = { stage_logs_json: logs };
    if (statusUpdate) update.status = statusUpdate;
    if (full.event === "started") update.started_at = new Date().toISOString();

    const { error: writeErr } = await supa
      .from("jobs")
      .update(update)
      .eq("id", jobId);
    if (writeErr) throw new Error(`emit_write_failed: ${writeErr.message}`);

    try {
      await supa
        .channel(jobChannel(jobId))
        .send({ type: "broadcast", event: "job", payload: full });
    } catch {
      // Realtime is best-effort — stage_logs_json is the source of truth.
    }
  };
}

function statusFromMessage(msg: LongJobMessage): JobStatus | null {
  if (msg.event === "completed") return "succeeded";
  if (msg.event === "failed") return "failed";
  if (msg.event === "started") return "running";
  if (msg.stage && JOB_STATUS_SET.has(msg.stage)) return msg.stage as JobStatus;
  return null;
}

async function markJob(
  jobId: string,
  status: JobStatus,
  fields: Partial<TablesUpdate<"jobs">>,
): Promise<void> {
  const supa = supabaseServer();
  const update: TablesUpdate<"jobs"> = {
    status,
    finished_at: new Date().toISOString(),
    ...fields,
  };
  await supa.from("jobs").update(update).eq("id", jobId);
}
