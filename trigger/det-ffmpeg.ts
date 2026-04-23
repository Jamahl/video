// DET-1: Trigger.dev task wrapping lib/det/ffmpeg#runFfmpeg.
// DET-2..DET-11 handlers can either call runFfmpeg directly (fast path) or
// invoke this task via trigger() for long-running ffmpeg work.

import { task } from "@trigger.dev/sdk";

import {
  runFfmpeg,
  type FfmpegInput,
  type FfmpegOutput,
  type FfmpegResult,
} from "@/lib/det/ffmpeg";
import { jobLogEmitter } from "@/lib/det/job-log";

export type FfmpegTaskPayload = {
  args: string[];
  inputs: FfmpegInput[];
  outputs: FfmpegOutput[];
  /** Optional: when present, emits LongJobMessage events on jobs.stage_logs_json. */
  job?: { job_id: string; tool_name: string };
  /** Override default signed-URL TTL. */
  signed_url_ttl_seconds?: number;
};

export const ffmpegTask = task({
  id: "det.ffmpeg",
  maxDuration: 600,
  run: async (payload: FfmpegTaskPayload): Promise<FfmpegResult> => {
    const emit = payload.job
      ? jobLogEmitter({ job_id: payload.job.job_id, tool_name: payload.job.tool_name })
      : undefined;
    return runFfmpeg(payload.args, payload.inputs, payload.outputs, {
      emit,
      job_id: payload.job?.job_id,
      tool_name: payload.job?.tool_name,
      signed_url_ttl_seconds: payload.signed_url_ttl_seconds,
    });
  },
});
