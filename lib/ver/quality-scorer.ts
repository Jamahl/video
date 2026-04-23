import "server-only";
import {
  verifyEdit,
  type VerifyEditDeps,
  type VerifyEditOutput,
} from "@/lib/tools/verify-edit";
import { defaultVideosRepo, IntelError, type VideosRepo } from "@/lib/repo/videos";

// VER-2 — batch wrapper over the verify_edit tool.
//
// Takes one or many (video, edit_description) pairs, resolves each edited
// video's parent via VideosRepo.getById, invokes verify_edit, and aggregates
// verdicts into a pass rate. Errors are captured per-item so one bad clip
// doesn't blow away the whole batch — the dashboard wants to see the
// failures.

export type ScoreInputItem = {
  video_id: string;
  edit_description: string;
  /** Override verify_edit's parent lookup; useful when testing in isolation. */
  parent_video_id?: string;
  /** Optional mask preview hint forwarded to verify_edit. */
  mask_id?: string;
  /** Arbitrary caller tag propagated to the result row. */
  label?: string;
};

export type ScoreItemResult =
  | {
      ok: true;
      input: ScoreInputItem;
      parent_video_id: string;
      result: VerifyEditOutput;
      latency_ms: number;
    }
  | {
      ok: false;
      input: ScoreInputItem;
      parent_video_id: string | null;
      error: string;
      latency_ms: number;
    };

export type ScoreBatchResult = {
  items: ScoreItemResult[];
  pass_count: number;
  fail_count: number;
  error_count: number;
  /** pass / (pass + fail). Errors are excluded from the denominator. */
  pass_rate: number;
  /** Mean GPT-4o score across successful verdicts. 0 if none. */
  mean_score: number;
  total_latency_ms: number;
};

export type ScoreBatchOptions = {
  repo?: VideosRepo;
  /** Forwarded to verify_edit — lets tests stub GPT-4o + ffmpeg. */
  verifyDeps?: VerifyEditDeps;
  /** Cap parallel verify_edit calls. Vision API limits make serial a fine default. */
  concurrency?: number;
  /** Swap the verify_edit handler wholesale (test hook). */
  verify?: (raw: unknown, deps: VerifyEditDeps) => Promise<VerifyEditOutput>;
};

/**
 * Single-clip convenience wrapper. Looks up parent_id on the edited video
 * and calls verify_edit with the given edit_description as the instruction.
 */
export async function scoreVideo(
  video_id: string,
  edit_description: string,
  opts: ScoreBatchOptions = {},
): Promise<ScoreItemResult> {
  const [item] = (await scoreBatch([{ video_id, edit_description }], opts)).items;
  return item;
}

export async function scoreBatch(
  inputs: ScoreInputItem[],
  opts: ScoreBatchOptions = {},
): Promise<ScoreBatchResult> {
  const repo = opts.repo ?? defaultVideosRepo();
  const verify = opts.verify ?? verifyEdit;
  const verifyDeps: VerifyEditDeps = { repo, ...(opts.verifyDeps ?? {}) };
  const concurrency = Math.max(1, Math.floor(opts.concurrency ?? 1));

  const items: ScoreItemResult[] = new Array(inputs.length);

  async function runOne(idx: number): Promise<void> {
    const input = inputs[idx];
    const started = Date.now();
    let parent_video_id: string | null = input.parent_video_id ?? null;
    try {
      if (!parent_video_id) {
        const row = await repo.getById(input.video_id);
        if (!row.parent_id) {
          throw new IntelError(
            "video_not_found",
            `scoreBatch: video ${input.video_id} has no parent_id`,
          );
        }
        parent_video_id = row.parent_id;
      }
      const result = await verify(
        {
          edited_video_id: input.video_id,
          parent_video_id,
          instruction: input.edit_description,
          mask_id: input.mask_id,
        },
        verifyDeps,
      );
      items[idx] = {
        ok: true,
        input,
        parent_video_id,
        result,
        latency_ms: Date.now() - started,
      };
    } catch (err) {
      items[idx] = {
        ok: false,
        input,
        parent_video_id,
        error: err instanceof Error ? err.message : String(err),
        latency_ms: Date.now() - started,
      };
    }
  }

  // Simple chunked concurrency — keeps dep-free and predictable.
  for (let start = 0; start < inputs.length; start += concurrency) {
    const slice = Array.from(
      { length: Math.min(concurrency, inputs.length - start) },
      (_, k) => runOne(start + k),
    );
    await Promise.all(slice);
  }

  return aggregate(items);
}

export function aggregate(items: ScoreItemResult[]): ScoreBatchResult {
  let pass = 0;
  let fail = 0;
  let error = 0;
  let score_sum = 0;
  let score_n = 0;
  let total_latency = 0;
  for (const it of items) {
    total_latency += it.latency_ms;
    if (!it.ok) {
      error++;
      continue;
    }
    score_sum += it.result.score;
    score_n++;
    if (it.result.verdict === "pass") pass++;
    else fail++;
  }
  const denom = pass + fail;
  return {
    items,
    pass_count: pass,
    fail_count: fail,
    error_count: error,
    pass_rate: denom === 0 ? 0 : pass / denom,
    mean_score: score_n === 0 ? 0 : score_sum / score_n,
    total_latency_ms: total_latency,
  };
}
