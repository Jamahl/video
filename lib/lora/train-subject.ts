import "server-only";
import { extractKeyframesFromUrl, packFramesZip, selectKeyframeTimestamps } from "./keyframes";
import { trainLora, type TrainerClient } from "./trainer";
import { subjectHash } from "./subject-hash";
import { DEFAULT_KEYFRAME_COUNT } from "./constants";
import { getSignedUrl, uploadObject } from "@/lib/storage";
import { SIGNED_URL_TTL_SECONDS } from "@/lib/clients/supabase";
import { findByHash as findLoraBySubjectHash, createLora, setStatus as setLoraStatus } from "@/lib/repo/loras";
import { log } from "@/lib/log";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/db";

// LORA-2 orchestrator.
//
// One function, two callers:
//   - trigger/train-lora.ts  — long-job task invoked by the dispatcher
//   - scripts/eval-lora-latency.ts — eval harness for PRD Appendix B Q1
//
// Pulled out of trigger/train-lora.ts so the eval harness doesn't depend on
// the Trigger.dev SDK runtime. Behavior moves 1:1: extract → zip → upload →
// sign → train → persist. Adds an explicit cache-hit short-circuit
// (LORA-4 prep) so the eval can compare cold vs warm latency.

export type TrainSubjectArgs = {
  video_id: string;
  video_url: string;
  duration_s: number;
  subject_description: string;
  destination: `${string}/${string}`;
  trigger_word?: string;
  keyframe_count?: number;
  steps?: number;

  // Injection seams — let the eval harness + tests drive without module
  // singletons. Defaults resolve to real supabase + Replicate clients.
  deps?: {
    supabaseClient?: SupabaseClient<Database>;
    trainerClient?: TrainerClient;
    extractFrames?: typeof extractKeyframesFromUrl;
  };
};

export type TrainSubjectResult = {
  lora_id: string;
  subject_hash: string;
  cached: boolean;
  status: "ready" | "failed";
  replicate_model_version: string | null;
  /** Time spent inside the Replicate training run (0 on cache hit). */
  training_seconds: number;
  /** End-to-end wall clock including extract + upload + poll overhead. */
  wall_time_ms: number;
  error?: string;
};

export async function trainSubjectLora(args: TrainSubjectArgs): Promise<TrainSubjectResult> {
  const t0 = Date.now();
  const hash = subjectHash(args.video_id, args.subject_description);
  const sbClient = args.deps?.supabaseClient;

  // Cache short-circuit (LORA-4 path). Caller (KARD-2) is the one that decides
  // whether to call us; if they do, we still defensively dedup here.
  //
  // Soft-miss contract: a Supabase error on findByHash MUST NOT abort the
  // training request. We log and fall through to a cold run. Better to
  // re-train a subject once than to fail an entire edit because the cache
  // layer had a transient blip.
  let cached: Awaited<ReturnType<typeof findLoraBySubjectHash>> = null;
  try {
    cached = await findLoraBySubjectHash(args.video_id, hash, {
      client: sbClient,
    });
  } catch (err) {
    log.warn(
      {
        video_id: args.video_id,
        subject_hash: hash,
        err: err instanceof Error ? err.message : String(err),
      },
      "loras.findByHash failed — treating as soft miss",
    );
  }
  if (cached?.status === "ready" && cached.replicate_model_version) {
    return {
      lora_id: cached.id,
      subject_hash: hash,
      cached: true,
      status: "ready",
      replicate_model_version: cached.replicate_model_version,
      training_seconds: 0,
      wall_time_ms: Date.now() - t0,
    };
  }

  const row = await createLora({
    video_id: args.video_id,
    subject_description: args.subject_description,
    subject_hash: hash,
    status: "training",
  }, { client: sbClient });

  try {
    const count = args.keyframe_count ?? DEFAULT_KEYFRAME_COUNT;
    const timestamps = selectKeyframeTimestamps(args.duration_s, count);
    const extract = args.deps?.extractFrames ?? extractKeyframesFromUrl;
    const frames = await extract(args.video_url, timestamps);
    const zipBuffer = await packFramesZip(frames);

    const path = `lora/${args.video_id}/${hash}.zip`;
    await uploadObject("videos", path, zipBuffer, {
      contentType: "application/zip",
      upsert: true,
      client: sbClient,
    });
    const zipUrl = await getSignedUrl("videos", path, {
      expiresIn: SIGNED_URL_TTL_SECONDS.playback,
      client: sbClient,
    });

    const result = await trainLora({
      zipUrl,
      destination: args.destination,
      triggerWord: args.trigger_word,
      steps: args.steps,
      client: args.deps?.trainerClient,
    });

    await setLoraStatus(row.id, result.status, {
      replicate_model_version: result.replicate_model_version,
      training_seconds: result.training_seconds,
    }, { client: sbClient });

    return {
      lora_id: row.id,
      subject_hash: hash,
      cached: false,
      status: result.status,
      replicate_model_version: result.replicate_model_version,
      training_seconds: result.training_seconds,
      wall_time_ms: Date.now() - t0,
      error: result.error,
    };
  } catch (err) {
    await setLoraStatus(row.id, "failed", {}, { client: sbClient });
    const message = err instanceof Error ? err.message : String(err);
    return {
      lora_id: row.id,
      subject_hash: hash,
      cached: false,
      status: "failed",
      replicate_model_version: null,
      training_seconds: 0,
      wall_time_ms: Date.now() - t0,
      error: message,
    };
  }
}
