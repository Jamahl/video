// Tiny adapter between runFfmpeg's internal emit stream and the dispatcher's
// HandlerContext.emitStage API. The dispatcher owns started / completed /
// failed lifecycle — handlers only push `stage` events. This helper forwards
// every `stage` LongJobMessage from runFfmpeg into ctx.emitStage with a
// stage-name map so well-known steps roll jobs.status correctly.

import type { EmitEvent } from "@/lib/det/ffmpeg";
import type { HandlerContext } from "@/lib/tools/dispatch";

// runFfmpeg emits `stage: "download" | "running" | "upload"`. Map the first
// to the `downloading` JobStatus so the FE can show a "Downloading source"
// bar without needing to know ffmpeg internals. `upload` has no matching
// JobStatus value; it stays at the generic "running" status via the
// dispatcher's default mapping.
const STAGE_MAP: Record<string, string> = {
  download: "downloading",
  running: "running",
  upload: "running",
};

export function stageForwarder(ctx: HandlerContext): EmitEvent {
  return async (msg) => {
    if (msg.event !== "stage" || !msg.stage) return;
    const stage = STAGE_MAP[msg.stage] ?? msg.stage;
    await ctx.emitStage(stage, {
      message: msg.message,
      payload: msg.payload,
    });
  };
}
