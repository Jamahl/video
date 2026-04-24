import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";

import { createSignedUploadUrl } from "@/lib/storage";
import { withRequestId } from "@/lib/log";

// FE-5 · POST /api/uploads/request
//
// Mints a signed upload URL for the `videos` bucket via DB-3's storage
// helper. The client PUTs raw bytes to `signedUrl`, then calls
// /api/uploads/finalize to create the videos row.

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const bodySchema = z.object({
  project_id: z.string().min(1),
  filename: z.string().min(1),
  content_type: z.string().optional(),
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

  const { project_id, filename } = parsed.data;
  const safeName = filename.replace(/[^a-zA-Z0-9.\-_]+/g, "_").slice(-120);
  const path = `${project_id}/${crypto.randomUUID()}-${safeName}`;
  try {
    const { signedUrl, token } = await createSignedUploadUrl("videos", path);
    log.info({ project_id, path }, "uploads.request ok");
    return NextResponse.json(
      {
        bucket: "videos",
        path,
        storage_key: `videos/${path}`,
        signedUrl,
        token,
      },
      { headers },
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    log.error({ project_id, path, err: message }, "uploads.request failed");
    return NextResponse.json(
      { error: "signed_url_failed", message },
      { status: 500, headers },
    );
  }
}
