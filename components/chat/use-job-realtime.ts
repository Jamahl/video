"use client";

import { useEffect, useRef } from "react";
import type { RealtimeChannel } from "@supabase/supabase-js";
import { supabaseBrowser } from "@/lib/clients/supabase";
import { jobChannel, type LongJobMessage } from "@/lib/tools/types";

// Subscribes to Supabase Realtime for each active jobId and forwards
// incoming LongJobMessage broadcasts. Dispatcher writes events via
// lib/tools/realtime.ts#broadcastJobEvent on `jobChannel(job_id)` with
// the LongJobMessage as the broadcast payload.
//
// Lifecycle:
//   - Open a channel per jobId on first appearance.
//   - Drop the channel after a "completed" or "failed" event lands, OR when
//     the caller stops listing the jobId in `activeJobIds`.
//   - Final cleanup on unmount.
export function useJobRealtime(opts: {
  activeJobIds: string[];
  onEvent: (msg: LongJobMessage) => void;
}) {
  const onEventRef = useRef(opts.onEvent);
  useEffect(() => {
    onEventRef.current = opts.onEvent;
  }, [opts.onEvent]);

  const subsRef = useRef<Map<string, RealtimeChannel>>(new Map());

  // Stable key so the effect only re-runs when the active set actually changes.
  const key = [...opts.activeJobIds].sort().join(",");

  useEffect(() => {
    const sb = supabaseBrowser();
    const desired = new Set(opts.activeJobIds);

    for (const jobId of desired) {
      if (subsRef.current.has(jobId)) continue;
      const channel = sb.channel(jobChannel(jobId));
      channel.on("broadcast", { event: "*" }, ({ payload }) => {
        const msg = payload as LongJobMessage | undefined;
        if (!msg || msg.job_id !== jobId) return;
        onEventRef.current(msg);
        if (msg.event === "completed" || msg.event === "failed") {
          const ch = subsRef.current.get(jobId);
          subsRef.current.delete(jobId);
          if (ch) void sb.removeChannel(ch);
        }
      });
      channel.subscribe();
      subsRef.current.set(jobId, channel);
    }

    for (const [jobId, ch] of subsRef.current) {
      if (!desired.has(jobId)) {
        subsRef.current.delete(jobId);
        void sb.removeChannel(ch);
      }
    }
    // key encodes the desired set; opts.activeJobIds intentionally excluded.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  useEffect(() => {
    const subs = subsRef.current;
    return () => {
      const sb = supabaseBrowser();
      for (const ch of subs.values()) void sb.removeChannel(ch);
      subs.clear();
    };
  }, []);
}
