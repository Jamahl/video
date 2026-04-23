// ORC-6 — pure stream builder that powers /api/jobs/[id]/stream.
//
// The reconnect route (and tests) plug concrete deps in:
//   fetchJob(id)          → current jobs row snapshot
//   subscribe(id, onEvent) → Supabase Realtime broadcast subscription
//
// Flow:
//   1. Fetch the row, replay every LongJobMessage from stage_logs_json as
//      SSE `job` events (marked with `resume: true` so the FE reducer can
//      idempotently dedupe against anything it already rendered).
//   2. If the row is already terminal (succeeded|failed), emit `done` + return.
//   3. Otherwise subscribe to jobChannel(id) and forward every broadcast as
//      an SSE `job` event. Close when the broadcast is terminal
//      (completed|failed), when the caller aborts, or when subscribe() fails.

import type { SSEEvent } from "@/lib/chat/sse";
import type { JobStatus, LongJobMessage } from "@/lib/tools/types";

export type JobSnapshot = {
  id: string;
  status: JobStatus;
  tool_name: string;
  stage_logs: LongJobMessage[];
};

export type JobSubscription = { close: () => void | Promise<void> };

export type SubscribeFn = (
  id: string,
  handlers: {
    onEvent: (msg: LongJobMessage) => void;
    onError?: (err: Error) => void;
  },
) => Promise<JobSubscription> | JobSubscription;

export type StreamJobReconnectDeps = {
  fetchJob: (id: string) => Promise<JobSnapshot | null>;
  subscribe: SubscribeFn;
};

const TERMINAL_JOB_STATUS = new Set<JobStatus>(["succeeded", "failed"]);

/**
 * Drive an SSE stream for a single in-flight (or already terminal) job.
 * Returns once the stream is done (terminal event, abort, or missing row).
 */
export async function streamJobReconnect(args: {
  id: string;
  send: (ev: SSEEvent) => void;
  signal?: AbortSignal;
  deps: StreamJobReconnectDeps;
}): Promise<void> {
  const { id, send, signal, deps } = args;

  const snapshot = await deps.fetchJob(id);
  if (!snapshot) {
    send({ type: "error", message: `job_not_found:${id}` });
    send({ type: "done" });
    return;
  }

  // Replay everything we've persisted so far. Flag payload.resume=true so the
  // FE reducer knows these are historical — not newly streaming.
  for (const ev of snapshot.stage_logs) {
    send({
      type: "job",
      payload: markResume(ev),
    });
  }

  if (TERMINAL_JOB_STATUS.has(snapshot.status)) {
    send({ type: "done" });
    return;
  }

  if (signal?.aborted) {
    send({ type: "done" });
    return;
  }

  await new Promise<void>((resolve) => {
    let closed = false;
    let sub: JobSubscription | null = null;

    const finish = async () => {
      if (closed) return;
      closed = true;
      try {
        if (sub) await sub.close();
      } catch {
        // swallow — we're tearing down anyway
      }
      send({ type: "done" });
      resolve();
    };

    let subResult: ReturnType<SubscribeFn>;
    try {
      subResult = deps.subscribe(id, {
        onEvent: (msg) => {
          if (closed) return;
          send({ type: "job", payload: msg });
          if (msg.event === "completed" || msg.event === "failed") {
            void finish();
          }
        },
        onError: (err) => {
          if (closed) return;
          send({
            type: "error",
            message: `realtime_error:${err.message}`,
          });
          void finish();
        },
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      send({ type: "error", message: `subscribe_failed:${message}` });
      void finish();
      return;
    }

    // Handle both sync and async subscribe() returns.
    Promise.resolve(subResult)
      .then((resolved) => {
        if (closed) {
          void resolved.close();
          return;
        }
        sub = resolved;
      })
      .catch((err: unknown) => {
        const message = err instanceof Error ? err.message : String(err);
        if (closed) return;
        send({ type: "error", message: `subscribe_failed:${message}` });
        void finish();
      });

    if (signal) {
      if (signal.aborted) {
        void finish();
      } else {
        signal.addEventListener("abort", () => void finish(), { once: true });
      }
    }
  });
}

function markResume(msg: LongJobMessage): LongJobMessage {
  const base = msg.payload ?? {};
  return {
    ...msg,
    payload: {
      ...(typeof base === "object" && base !== null ? (base as Record<string, unknown>) : {}),
      resume: true,
    },
  };
}
