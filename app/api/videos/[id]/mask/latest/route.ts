import { NextResponse, type NextRequest } from "next/server";

import { listByVideo } from "@/lib/repo/masks";
import { signStorageKey } from "@/lib/storage";
import { withRequestId } from "@/lib/log";

// FE-7 · GET /api/videos/[id]/mask/latest
//
// Returns the most recent mask row for a video with `sam2_output_url` signed
// for playback, so the FE can render it as an overlay. 404 when the video
// has no masks yet (caller should hide the overlay + correct UI).

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> },
): Promise<Response> {
  const { id } = await ctx.params;
  const requestId = crypto.randomUUID();
  const log = withRequestId(requestId);
  const headers = { "x-request-id": requestId };

  try {
    const rows = await listByVideo(id);
    const latest = rows.find((r) => r.sam2_output_url);
    if (!latest || !latest.sam2_output_url) {
      return NextResponse.json({ error: "no_mask" }, { status: 404, headers });
    }
    const mask_url = await signStorageKey(latest.sam2_output_url);
    return NextResponse.json(
      {
        mask_id: latest.id,
        mask_url,
        storage_key: latest.sam2_output_url,
        object_description: latest.object_description,
        coverage_frames: latest.coverage_frames,
        quality_score: latest.quality_score,
        source: latest.source,
      },
      { headers },
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    log.error({ video_id: id, err: message }, "mask.latest failed");
    return NextResponse.json(
      { error: "mask_lookup_failed", message },
      { status: 500, headers },
    );
  }
}
