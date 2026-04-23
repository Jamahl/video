import { task } from "@trigger.dev/sdk";
import { trainSubjectLora } from "@/lib/lora/train-subject";
import type { TrainLoraPayload } from "@/lib/lora/types";

// LORA-1/2 Trigger.dev task. Thin wrapper over lib/lora/train-subject.ts.
// Trigger.dev is required because (a) training takes minutes and (b) ffmpeg
// frame extraction needs a Node runtime with spawn access.
//
// The dispatcher (ORC-3+) writes stage_logs + jobs.status around this call;
// we return the final TrainSubjectResult so the wrapper can append
// `completed`/`failed` to stage_logs_json.
export const trainLoraTask = task({
  id: "train-lora",
  maxDuration: 15 * 60,
  run: async (payload: TrainLoraPayload) => {
    const result = await trainSubjectLora({
      video_id: payload.video_id,
      video_url: payload.video_url,
      duration_s: payload.duration_s,
      subject_description: payload.subject_description,
      destination: payload.destination,
      trigger_word: payload.trigger_word,
      keyframe_count: payload.keyframe_count,
      steps: payload.steps,
    });
    if (result.status === "failed") {
      throw new Error(result.error ?? "lora training failed");
    }
    return { job_id: payload.job_id, ...result };
  },
});
