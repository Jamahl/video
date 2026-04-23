import { type NextRequest, NextResponse } from "next/server";

import { createSSEStream, SSE_HEADERS } from "@/lib/chat/sse";
import { streamJobReconnect, type JobSnapshot } from "@/lib/chat/job-stream";
import { supabaseJobSubscriber } from "@/lib/chat/supabase-subscribe";
import { supabaseServer } from "@/lib/clients/supabase";
import { getJob } from "@/lib/repo/jobs";
import { withRequestId } from "@/lib/log";
import type { JobStatus, LongJobMessage } from "@/lib/tools/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET /api/jobs/:id/stream
//
// Reconnect endpoint for /api/chat SSE. When the client loses its chat SSE
// mid-edit, it fetches this URL with the job_id from the last tool_result
// event. We:
//   1. read jobs.stage_logs_json and replay every persisted LongJobMessage
//      (tagged payload.resume=true so the FE can dedupe against locally
//      stored events)
//   2. if the row is already terminal, send `done` and close
//   3. otherwise subscribe to Supabase Realtime jobChannel(id) and forward
//      every broadcast until a terminal `completed` / `failed` event lands
//      (or the client aborts).
export async function GET(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> },
): Promise<Response> {
  const { id } = await ctx.params;
  const requestId = crypto.randomUUID();
  const log = withRequestId(requestId);

  if (!id) {
    return NextResponse.json(
      { error: "missing_job_id" },
      { status: 400, headers: { "x-request-id": requestId } },
    );
  }

  const sse = createSSEStream();
  req.signal.addEventListener("abort", () => sse.close());
  const subscribe = supabaseJobSubscriber(supabaseServer());

  (async () => {
    try {
      await streamJobReconnect({
        id,
        send: (ev) => sse.send(ev),
        signal: req.signal,
        deps: {
          fetchJob: async (jobId) => loadJob(jobId, log),
          subscribe,
        },
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      log.error({ err: message, jobId: id }, "job reconnect failed");
      sse.send({ type: "error", message });
      sse.send({ type: "done" });
    } finally {
      sse.close();
    }
  })();

  return new Response(sse.stream, {
    headers: { ...SSE_HEADERS, "x-request-id": requestId },
  });
}

async function loadJob(
  id: string,
  log: ReturnType<typeof withRequestId>,
): Promise<JobSnapshot | null> {
  const row = await getJob(id);
  if (!row) {
    log.warn({ jobId: id }, "job reconnect: row not found");
    return null;
  }
  const stage_logs = Array.isArray(row.stage_logs_json)
    ? (row.stage_logs_json as unknown as LongJobMessage[])
    : [];
  return {
    id: row.id,
    status: row.status as JobStatus,
    tool_name: row.tool_name,
    stage_logs,
  };
}
