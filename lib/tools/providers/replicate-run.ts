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

  let prediction = await client.predictions.create({ version, input });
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
