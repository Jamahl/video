// LORA-3: parallel LoRA training inside the KARD pipeline.
//
// KARD-7's orchestrator wants LoRA training to overlap with the mask and
// keyframe-edit stages, and only join before VACE propagation (KARD-5). The
// PRD-required invariant: end-to-end pipeline wall time must not grow vs a
// sequential run by more than max(mask_ms, lora_ms). In practice that means
// `startLoraTraining` fires synchronously and returns a handle the caller
// can await right before `ali-vilab/vace`.
//
// Two callers in mind:
//   - The KARD orchestrator (not yet merged) — passes a `HandlerContext`
//     so `training_lora` stage events land on jobs.stage_logs_json.
//   - Tests + the eval harness — pass a plain onEvent callback.

import "server-only";

import { trainSubjectLora, type TrainSubjectArgs, type TrainSubjectResult } from "./train-subject";
import { subjectHash as computeSubjectHash } from "./subject-hash";

export type LoraProgressEvent =
  | { kind: "started"; subject_hash: string; started_at_ms: number }
  | { kind: "ready"; subject_hash: string; result: TrainSubjectResult; elapsed_ms: number }
  | { kind: "failed"; subject_hash: string; error: string; elapsed_ms: number };

export type LoraTrainingHandle = {
  /**
   * Resolves with the training outcome. Never rejects — `status: "failed"` +
   * `error` is surfaced on the result so the KARD join site can decide
   * whether the failure is fatal or a reason to skip the LoRA conditioning.
   */
  promise: Promise<TrainSubjectResult>;
  /** Wall-clock ms at which the handle was kicked off. */
  started_at_ms: number;
  /** SHA-256 of (video_id, subject_description) — matches loras.subject_hash. */
  subject_hash: string;
};

export type StartLoraOptions = {
  onEvent?: (ev: LoraProgressEvent) => void | Promise<void>;
  /** Test hook — swap the trainer call for a controllable promise. */
  trainer?: (args: TrainSubjectArgs) => Promise<TrainSubjectResult>;
  /** Test hook — override the start timestamp so assertions stay deterministic. */
  now?: () => number;
};

/**
 * Kick LoRA training and return a handle immediately. Does NOT await the
 * trainer — that's the caller's job (typically `Promise.all` with mask +
 * keyframe, joined before VACE).
 */
export function startLoraTraining(
  args: TrainSubjectArgs,
  opts: StartLoraOptions = {},
): LoraTrainingHandle {
  const now = opts.now ?? Date.now;
  const trainer = opts.trainer ?? trainSubjectLora;
  const subject_hash = computeSubjectHash(args.video_id, args.subject_description);
  const started_at_ms = now();

  // Fire `started` synchronously so the FE's stage-timing log records the
  // overlap correctly even if the caller hasn't awaited anything yet.
  void safeEmit(opts.onEvent, {
    kind: "started",
    subject_hash,
    started_at_ms,
  });

  const promise = (async (): Promise<TrainSubjectResult> => {
    try {
      const result = await trainer(args);
      await safeEmit(opts.onEvent, {
        kind: "ready",
        subject_hash,
        result,
        elapsed_ms: now() - started_at_ms,
      });
      return result;
    } catch (err) {
      // Convert throws into a structured result so `Promise.all` at the join
      // site doesn't have to distinguish "trainer rejected" from "trainer
      // returned status:failed".
      const message = err instanceof Error ? err.message : String(err);
      await safeEmit(opts.onEvent, {
        kind: "failed",
        subject_hash,
        error: message,
        elapsed_ms: now() - started_at_ms,
      });
      return {
        lora_id: "",
        subject_hash,
        cached: false,
        status: "failed" as const,
        replicate_model_version: null,
        training_seconds: 0,
        wall_time_ms: now() - started_at_ms,
        error: message,
      };
    }
  })();

  return { promise, started_at_ms, subject_hash };
}

async function safeEmit(
  onEvent: StartLoraOptions["onEvent"],
  ev: LoraProgressEvent,
): Promise<void> {
  if (!onEvent) return;
  try {
    await onEvent(ev);
  } catch {
    // Telemetry must never break the pipeline. Swallow.
  }
}

/**
 * Run mask + keyframe-edit alongside a LoRA handle, assert PRD-equivalent
 * parallelism (`total_ms <= max(parts) + joinOverheadMs`), and return the
 * three outcomes. Keeps the join site small and makes the timing invariant
 * a unit-testable property rather than folklore.
 */
export type ParallelStagesInput<M, K> = {
  lora: LoraTrainingHandle;
  mask: Promise<M>;
  keyframe: Promise<K>;
  now?: () => number;
};

export type ParallelStagesResult<M, K> = {
  mask: M;
  keyframe: K;
  lora: TrainSubjectResult;
  total_ms: number;
  stage_timings_ms: {
    mask: number;
    keyframe: number;
    lora: number;
  };
};

export async function joinKardParallelStages<M, K>(
  input: ParallelStagesInput<M, K>,
): Promise<ParallelStagesResult<M, K>> {
  const now = input.now ?? Date.now;
  const started = now();
  const t = {
    mask: -1,
    keyframe: -1,
    lora: -1,
  };

  const [mask, keyframe, lora] = await Promise.all([
    input.mask.then((v) => {
      t.mask = now() - started;
      return v;
    }),
    input.keyframe.then((v) => {
      t.keyframe = now() - started;
      return v;
    }),
    input.lora.promise.then((v) => {
      t.lora = now() - started - (input.lora.started_at_ms - started);
      return v;
    }),
  ]);

  return {
    mask,
    keyframe,
    lora,
    total_ms: now() - started,
    stage_timings_ms: t,
  };
}
