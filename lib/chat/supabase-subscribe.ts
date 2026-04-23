import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/db";
import { LONG_JOB_EVENTS, jobChannel, type LongJobMessage } from "@/lib/tools/types";
import type { SubscribeFn } from "@/lib/chat/job-stream";

// Supabase Realtime broadcast subscription bound to jobChannel(id).
// Wires one listener per LongJobEvent name because Supabase's on("broadcast")
// filter doesn't support wildcards — see @supabase/realtime-js d.ts.

export function supabaseJobSubscriber(
  client: SupabaseClient<Database>,
): SubscribeFn {
  return (id, { onEvent, onError }) => {
    const channel = client.channel(jobChannel(id));

    for (const event of LONG_JOB_EVENTS) {
      channel.on("broadcast", { event }, (msg) => {
        const payload = (msg as { payload?: LongJobMessage }).payload;
        if (payload) onEvent(payload);
      });
    }

    channel.subscribe((status) => {
      if (onError && (status === "CHANNEL_ERROR" || status === "TIMED_OUT")) {
        onError(new Error(`channel_${status.toLowerCase()}`));
      }
    });

    return {
      close: async () => {
        try {
          await client.removeChannel(channel);
        } catch {
          // already gone
        }
      },
    };
  };
}
