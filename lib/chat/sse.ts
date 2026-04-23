// Server-Sent Events wire format. Keeps the protocol in one place so FE
// subscribers and tests don't drift from the route handler.
//
// Event types the /api/chat loop emits:
//   - "token"       — { delta: string } from OpenAI assistant content deltas
//   - "tool_call"   — { id, name, args } after the model finishes requesting a call
//   - "tool_result" — { id, name, ok, result?, error?, job_id? } dispatcher return
//   - "job"         — LongJobMessage re-broadcast for long-running dispatches
//   - "message"     — { content } final assistant text for this turn
//   - "done"        — end-of-turn marker; client closes
//   - "error"       — { message } terminal error

import type { LongJobMessage } from "@/lib/tools/types";

export const SSE_HEADERS: Record<string, string> = {
  "Content-Type": "text/event-stream; charset=utf-8",
  "Cache-Control": "no-cache, no-transform",
  Connection: "keep-alive",
  "X-Accel-Buffering": "no",
};

export type SSEEvent =
  | { type: "token"; delta: string }
  | {
      type: "tool_call";
      id: string;
      name: string;
      args: Record<string, unknown>;
    }
  | {
      type: "tool_result";
      id: string;
      name: string;
      ok: boolean;
      result?: unknown;
      error?: string;
      job_id?: string;
    }
  | { type: "job"; payload: LongJobMessage }
  | { type: "message"; content: string }
  | { type: "done" }
  | { type: "error"; message: string };

export function formatSSE(ev: SSEEvent): string {
  const { type, ...rest } = ev;
  return `event: ${type}\ndata: ${JSON.stringify(rest)}\n\n`;
}

export function createSSEStream(): {
  stream: ReadableStream<Uint8Array>;
  send: (ev: SSEEvent) => void;
  close: () => void;
  signal: AbortSignal;
} {
  const encoder = new TextEncoder();
  const ctrl = new AbortController();
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  let closed = false;

  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
    },
    cancel() {
      closed = true;
      ctrl.abort();
    },
  });

  const send = (ev: SSEEvent) => {
    if (closed) return;
    controller.enqueue(encoder.encode(formatSSE(ev)));
  };

  const close = () => {
    if (closed) return;
    closed = true;
    try {
      controller.close();
    } catch {
      // Already closed by consumer; benign.
    }
  };

  return { stream, send, close, signal: ctrl.signal };
}
