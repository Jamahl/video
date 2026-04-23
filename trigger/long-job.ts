// Generic long-job pattern (ORC-4).
//
// One task handles every generation / kard_editing tool. Its single job:
//
//   1. look up the registered LongToolHandler for `tool_name`
//   2. run it with a HandlerContext whose emitStage both:
//        a) appends the LongJobMessage to jobs.stage_logs_json + updates status
//        b) broadcasts the same message over Supabase Realtime
//           on jobChannel(job_id) so FE sees it in real time
//   3. bubble any throw back to the dispatcher's wrapper — the wrapper
//      already emits `failed` + sets jobs.status
//
// The dispatcher's wrapper (lib/tools/long-invoke.ts) has already:
//   - created the jobs row
//   - emitted "started"
//   - stamped jobs.trigger_run_id
//
// So this task only writes the handler-emitted stage events + terminal
// payload. Terminal `completed`/`failed` events land on stage_logs_json the
// moment this task returns; the dispatcher wrapper writes the final status.

import { task } from "@trigger.dev/sdk";

import { supabaseServer } from "@/lib/clients/supabase";
import { getLongHandler, type HandlerContext } from "@/lib/tools/dispatch";
import { repoJobsRepo, type JobsRepo } from "@/lib/tools/jobs-repo";
import { broadcastJobEvent } from "@/lib/tools/realtime";
import type { JobStatus, LongJobMessage } from "@/lib/tools/types";
import type { LongJobTaskPayload } from "@/lib/tools/long-invoke";
import "@/lib/tools/handlers"; // side-effect: register default handlers

export const longJobTask = task({
  id: "long-job",
  maxDuration: 30 * 60, // 30 min hard ceiling for a single tool run
  run: async (payload: LongJobTaskPayload) => {
    const { job_id, tool_name, args, project_id, video_id, request_id } = payload;

    const handler = getLongHandler(tool_name);
    if (!handler) {
      throw new Error(`no_long_handler_registered:${tool_name}`);
    }

    const repo: JobsRepo = repoJobsRepo();
    const supabase = supabaseServer();

    const emit = buildEmitter({ job_id, tool_name, repo, supabase });

    const ctx: HandlerContext = {
      project_id,
      video_id,
      request_id,
      job_id,
      emitStage: async (stage, opts = {}) => {
        await emit({
          job_id,
          tool_name,
          event: "stage",
          stage,
          pct: opts.pct,
          message: opts.message,
          payload: opts.payload,
          ts: new Date().toISOString(),
        });
      },
    };

    try {
      const result = await handler.run(args, ctx);
      return result;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      // The dispatcher wrapper will mark `failed` on the jobs row when this
      // throw propagates back. We still broadcast a `failed` event here so
      // the FE sees the terminal signal at real-time speed.
      await emit({
        job_id,
        tool_name,
        event: "failed",
        message,
        ts: new Date().toISOString(),
      });
      throw err;
    }
  },
});

// --- helpers ---------------------------------------------------------------

type Emitter = (msg: LongJobMessage) => Promise<void>;

export function buildEmitter(params: {
  job_id: string;
  tool_name: string;
  repo: JobsRepo;
  supabase: Parameters<typeof broadcastJobEvent>[0];
}): Emitter {
  const { job_id, tool_name, repo, supabase } = params;
  return async (msg: LongJobMessage) => {
    const enriched: LongJobMessage = {
      ...msg,
      job_id,
      tool_name,
      ts: msg.ts ?? new Date().toISOString(),
    };

    // Durable: append to stage_logs_json + roll jobs.status.
    try {
      await repo.appendStageLog(job_id, enriched);
    } catch {
      // non-fatal; we still want to broadcast for the live FE
    }
    const nextStatus = mapEventToStatus(enriched);
    if (nextStatus) {
      try {
        await repo.updateStatus(job_id, nextStatus);
      } catch {
        // non-fatal
      }
    }

    // Live: broadcast to Realtime channel.
    await broadcastJobEvent(supabase, enriched);
  };
}

const JOB_STATUSES = new Set<JobStatus>([
  "queued",
  "running",
  "masking",
  "scene_graph",
  "training_lora",
  "keyframe",
  "propagating",
  "verifying",
  "retrying",
  "compositing",
  "generating",
  "downloading",
  "transcribing",
  "burning",
  "succeeded",
  "failed",
]);

function mapEventToStatus(msg: LongJobMessage): JobStatus | null {
  if (msg.event === "failed") return "failed";
  if (msg.event === "retrying") return "retrying";
  if (msg.event === "completed") {
    // Don't roll status to "succeeded" here — the dispatcher wrapper writes
    // that only after it validates the handler return. We leave the task to
    // surface per-stage statuses and stay on the last stage until the wrapper
    // closes out.
    return null;
  }
  if (msg.event === "stage" && msg.stage && JOB_STATUSES.has(msg.stage as JobStatus)) {
    return msg.stage as JobStatus;
  }
  return null;
}
