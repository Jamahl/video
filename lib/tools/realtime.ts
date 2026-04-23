// Supabase Realtime broadcaster for long-job events.
//
// Usage:
//   await broadcastJobEvent(supabaseServer(), message)
//
// Frontends subscribe to `jobChannel(job_id)` and listen for a broadcast with
// `event: message.event` ("started" | "stage" | "progress" | "completed" |
// "failed" | "retrying"). The full LongJobMessage is always sent as the payload
// so reconnect-after-disconnect (ORC-6) can replay without guesswork.
//
// We send via channel.send({type: "broadcast", ...}) instead of httpSend() so
// the same helper works both from the Trigger.dev worker (server) and from
// live test harnesses without a websocket round-trip. Supabase handles the
// broadcast fan-out server-side.

import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/db";
import { jobChannel, type LongJobMessage } from "@/lib/tools/types";

export type BroadcastResult = {
  ok: boolean;
  /** Channel.send() outcome: "ok" | "timed out" | "error" | error message. */
  status: string;
};

export async function broadcastJobEvent(
  client: SupabaseClient<Database> | Pick<SupabaseClient<Database>, "channel">,
  message: LongJobMessage,
  opts: { timeoutMs?: number } = {},
): Promise<BroadcastResult> {
  if (!message.job_id) {
    return { ok: false, status: "missing_job_id" };
  }

  const channel = client.channel(jobChannel(message.job_id));

  try {
    const res = await channel.send(
      {
        type: "broadcast",
        event: message.event,
        payload: {
          ...message,
          ts: message.ts ?? new Date().toISOString(),
        },
      },
      opts.timeoutMs !== undefined ? { timeout: opts.timeoutMs } : undefined,
    );
    return { ok: res === "ok", status: String(res) };
  } catch (err) {
    return {
      ok: false,
      status: err instanceof Error ? err.message : String(err),
    };
  }
}
