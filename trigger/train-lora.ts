import { task } from "@trigger.dev/sdk";
import { extractKeyframesFromUrl, packFramesZip, selectKeyframeTimestamps } from "@/lib/lora/keyframes";
import { trainLora } from "@/lib/lora/trainer";
import { subjectHash } from "@/lib/lora/subject-hash";
import { DEFAULT_KEYFRAME_COUNT } from "@/lib/lora/constants";
import { getSignedUrl, uploadObject } from "@/lib/storage";
import { SIGNED_URL_TTL_SECONDS } from "@/lib/clients/supabase";
import { insertLora, updateLora } from "@/lib/repo/loras";
import type { TrainLoraPayload } from "@/lib/lora/types";

// LORA-1 Trigger.dev task. Orchestrates: extract frames → zip → upload →
// sign → train → persist. Always Trigger.dev because (a) training takes
// minutes and (b) ffmpeg extraction needs a Node runtime with spawn access.
//
// stage_logs are written to the parent `jobs.stage_logs_json` by the caller;
// this task returns the final LoraTrainingResult so the dispatcher (ORC-3+)
// can append `completed`/`failed` events.

export const trainLoraTask = task({
  id: "train-lora",
  maxDuration: 15 * 60, // 15 minutes; POLL_TIMEOUT_MS is the hard ceiling
  run: async (payload: TrainLoraPayload) => {
    const {
      job_id,
      video_id,
      video_url,
      duration_s,
      subject_description,
      destination,
      trigger_word,
      keyframe_count,
      steps,
    } = payload;

    const hash = subjectHash(video_id, subject_description);
    const row = await insertLora({
      video_id,
      subject_description,
      subject_hash: hash,
      status: "training",
    });

    try {
      const count = keyframe_count ?? DEFAULT_KEYFRAME_COUNT;
      const timestamps = selectKeyframeTimestamps(duration_s, count);
      const frames = await extractKeyframesFromUrl(video_url, timestamps);
      const zipBuffer = await packFramesZip(frames);

      // Store under `videos/lora/{videoId}/{subjectHash}.zip` — frozen bucket,
      // namespaced prefix, same object is reused by LORA-4 cache lookups.
      const path = `lora/${video_id}/${hash}.zip`;
      await uploadObject("videos", path, zipBuffer, {
        contentType: "application/zip",
        upsert: true,
      });
      const zipUrl = await getSignedUrl("videos", path, {
        expiresIn: SIGNED_URL_TTL_SECONDS.playback,
      });

      const result = await trainLora({
        zipUrl,
        destination,
        triggerWord: trigger_word,
        steps,
      });

      await updateLora({
        id: row.id,
        status: result.status,
        replicate_model_version: result.replicate_model_version,
        training_seconds: result.training_seconds,
      });

      return { job_id, lora_id: row.id, ...result };
    } catch (err) {
      await updateLora({
        id: row.id,
        status: "failed",
      });
      throw err;
    }
  },
});
