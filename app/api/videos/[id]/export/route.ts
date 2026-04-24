import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";

import { getVideo } from "@/lib/repo/videos";
import { dispatchTool, type DispatchContext } from "@/lib/tools/dispatch";
import "@/lib/tools/handlers"; // side-effect: registerDefaultHandlers()
import { createSSEStream, SSE_HEADERS } from "@/lib/chat/sse";
import { withRequestId } from "@/lib/log";

// FE-8 · POST /api/videos/[id]/export
//
// Fires the DET-11 export_video handler via the normal dispatcher so the
// same jobs row + LongJobMessage stream machinery applies. Streams SSE so
// the FE can render progress, and on completion sends a final `export`
// event carrying the 24h-signed download URL from the exports bucket.

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const bodySchema = z.object({
  container: z.enum(["mp4", "webm"]).default("mp4"),
  aspect_ratio: z.enum(["9:16", "1:1", "16:9", "4:5"]).optional(),
  max_width: z.number().int().min(256).max(4096).default(1080),
  bitrate_kbps: z.number().int().min(500).max(40000).default(8000),
});

export async function POST(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> },
): Promise<Response> {
  const { id } = await ctx.params;
  const requestId = crypto.randomUUID();
  const log = withRequestId(requestId);

  let raw: unknown = {};
  try {
    raw = await req.json();
  } catch {
    // empty body is fine — all fields default
  }
  const parsed = bodySchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "invalid_input", issues: parsed.error.issues },
      { status: 400, headers: { "x-request-id": requestId } },
    );
  }

  const video = await getVideo(id).catch(() => null);
  if (!video) {
    return NextResponse.json(
      { error: "video_not_found" },
      { status: 404, headers: { "x-request-id": requestId } },
    );
  }

  const sse = createSSEStream();
  req.signal.addEventListener("abort", () => sse.close());

  const dispatchCtx: DispatchContext = {
    project_id: video.project_id,
    video_id: video.id,
    request_id: requestId,
    onEvent: (ev) => sse.send({ type: "job", payload: ev }),
    signal: req.signal,
  };

  (async () => {
    try {
      const result = await dispatchTool(
        "export_video",
        { video_id: video.id, ...parsed.data },
        dispatchCtx,
      );
      if (result.ok) {
        sse.send({ type: "message", content: JSON.stringify(result.result) });
      } else {
        sse.send({
          type: "error",
          message: result.error ?? "export_failed",
        });
      }
      sse.send({ type: "done" });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      log.error({ err: message, video_id: id }, "export dispatch failed");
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
