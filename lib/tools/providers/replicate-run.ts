// Minimal Replicate prediction runner with progress callbacks.
//
// Replicate's REST API doesn't stream percentage — we parse percentage from
// prediction logs when the model emits a tqdm-style bar, and fall back to an
// elapsed-vs-budget estimate so the FE always has a moving bar. `run()` is
// the real client; tests inject a `RunPredictionFn` stub to skip the network.

import { parseProgressFromLogs } from "replicate";
import { replicate } from "@/lib/clients/replicate";

export type PredictionStatus =
  | "starting"
  | "processing"
  | "succeeded"
  | "failed"
  | "canceled"
  | "aborted";

export type PredictionProgress = {
  id: string;
  status: PredictionStatus;
  pct: number; // 0-100, monotonic best-effort
  logs: string | null;
  elapsedMs: number;
};

export type RunPredictionArgs = {
  version: string;
  input: Record<string, unknown>;
  budgetMs: number;
  pollIntervalMs?: number;
  onProgress?: (p: PredictionProgress) => void | Promise<void>;
  signal?: AbortSignal;
};

export type RunPredictionResult = {
  id: string;
  output: unknown;
  status: PredictionStatus;
  totalMs: number;
  metrics?: Record<string, unknown>;
};

export type RunPredictionFn = (args: RunPredictionArgs) => Promise<RunPredictionResult>;

const TERMINAL: readonly PredictionStatus[] = [
  "succeeded",
  "failed",
  "canceled",
  "aborted",
];

export const runPrediction: RunPredictionFn = async ({
  version,
  input,
  budgetMs,
  pollIntervalMs = 2000,
  onProgress,
  signal,
}) => {
  const client = replicate();
  const started = Date.now();

  let prediction = await createWithRateLimitRetry(
    () => client.predictions.create({ version, input }),
    signal,
  );
  let lastPct = 0;

  while (!TERMINAL.includes(prediction.status as PredictionStatus)) {
    if (signal?.aborted) {
      try {
        await client.predictions.cancel(prediction.id);
      } catch {
        // best-effort
      }
      throw new Error("aborted");
    }

    const elapsed = Date.now() - started;
    const pct = estimatePct({
      logs: prediction.logs ?? "",
      elapsed,
      budgetMs,
      last: lastPct,
    });
    lastPct = pct;

    await onProgress?.({
      id: prediction.id,
      status: prediction.status as PredictionStatus,
      pct,
      logs: prediction.logs ?? null,
      elapsedMs: elapsed,
    });

    await sleep(pollIntervalMs, signal);
    prediction = await client.predictions.get(prediction.id);
  }

  const totalMs = Date.now() - started;

  if (prediction.status !== "succeeded") {
    const reason =
      typeof prediction.error === "string"
        ? prediction.error
        : prediction.error
          ? JSON.stringify(prediction.error)
          : prediction.status;
    throw new ReplicateRunError(
      reason,
      prediction.status as PredictionStatus,
      prediction.id,
    );
  }

  await onProgress?.({
    id: prediction.id,
    status: "succeeded",
    pct: 100,
    logs: prediction.logs ?? null,
    elapsedMs: totalMs,
  });

  return {
    id: prediction.id,
    output: prediction.output,
    status: "succeeded",
    totalMs,
    metrics: prediction.metrics ?? undefined,
  };
};

export function estimatePct({
  logs,
  elapsed,
  budgetMs,
  last,
}: {
  logs: string;
  elapsed: number;
  budgetMs: number;
  last: number;
}): number {
  const parsed = logs ? parseProgressFromLogs(logs) : null;
  const fromLogs = parsed ? Math.round(parsed.percentage * 100) : 0;
  const fromTime = Math.round((elapsed / budgetMs) * 100);
  const combined = Math.max(fromLogs, fromTime);
  // Never hit 100 until the prediction actually succeeds.
  const clamped = Math.min(95, Math.max(1, combined));
  return Math.max(last, clamped);
}

export class ReplicateRunError extends Error {
  readonly status: PredictionStatus;
  readonly predictionId: string;
  constructor(message: string, status: PredictionStatus, predictionId: string) {
    super(message);
    this.name = "ReplicateRunError";
    this.status = status;
    this.predictionId = predictionId;
  }
}

// Replicate throttles accounts with < $5 credit to 6 req/min + burst 1.
// Honor `retry_after` from the 429 body (Replicate surfaces it directly
// on the error JSON) so the whole pipeline doesn't eat the failure.
async function createWithRateLimitRetry<T>(
  fn: () => Promise<T>,
  signal?: AbortSignal,
  maxAttempts = 4,
): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      const status = getErrorStatus(err);
      if (status !== 429) throw err;
      const retryAfter = getRetryAfterSeconds(err);
      const waitMs = (retryAfter ?? Math.min(30, 2 ** attempt)) * 1000 + 500;
      await sleep(waitMs, signal);
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

function getErrorStatus(err: unknown): number | null {
  if (!err || typeof err !== "object") return null;
  const anyErr = err as Record<string, unknown>;
  const response = anyErr.response as Record<string, unknown> | undefined;
  const status = response?.status;
  return typeof status === "number" ? status : null;
}

function getRetryAfterSeconds(err: unknown): number | null {
  if (!err || typeof err !== "object") return null;
  const message = (err as { message?: unknown }).message;
  if (typeof message !== "string") return null;
  const m = /"retry_after"\s*:\s*(\d+)/.exec(message);
  if (m) return Number(m[1]);
  const m2 = /retry.?after[^0-9]+(\d+)/i.exec(message);
  if (m2) return Number(m2[1]);
  return null;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error("aborted"));
    const t = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      reject(new Error("aborted"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}
