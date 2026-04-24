import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";

import { createVideo } from "@/lib/repo/videos";
import { withRequestId } from "@/lib/log";

// FE-5 · POST /api/uploads/finalize
//
// Called after the client finishes PUTting bytes to the signed upload URL.
// Inserts a videos row with `source_type='upload'` and returns it.

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const bodySchema = z.object({
  project_id: z.string().min(1),
  storage_key: z.string().min(1),
  filename: z.string().optional(),
  duration_s: z.number().positive().optional(),
  aspect_ratio: z.enum(["9:16", "1:1", "16:9", "4:5"]).optional(),
});

export async function POST(req: NextRequest): Promise<Response> {
  const requestId = crypto.randomUUID();
  const log = withRequestId(requestId);
  const headers = { "x-request-id": requestId };

  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400, headers });
  }
  const parsed = bodySchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "invalid_input", issues: parsed.error.issues },
      { status: 400, headers },
    );
  }
  const { project_id, storage_key, filename, duration_s, aspect_ratio } =
    parsed.data;

  try {
    const video = await createVideo({
      project_id,
      source_type: "upload",
      storage_key,
      prompt: filename ?? null,
      duration_s: duration_s ?? null,
      aspect_ratio: aspect_ratio ?? null,
    });
    log.info({ project_id, video_id: video.id, storage_key }, "uploads.finalize ok");
    return NextResponse.json({ video }, { headers });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    log.error({ project_id, storage_key, err: message }, "uploads.finalize failed");
    return NextResponse.json(
      { error: "create_video_failed", message },
      { status: 500, headers },
    );
  }
}
