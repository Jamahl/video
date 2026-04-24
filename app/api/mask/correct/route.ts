import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";

import { withRequestId } from "@/lib/log";
import {
  correctMask,
  MaskCorrectError,
  type CorrectMaskOutput,
} from "@/lib/mask/correct";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// MASK-5 · POST /api/mask/correct
//
// Body:
//   { video_id, x_pct, y_pct, frame_t, object_description?, frame_width?, frame_height? }
//
// Runs SAM2 point-prompt → RVM → upload to `masks` bucket → createMask row
// with source='point'. Returns the MASK-4-compatible output shape.

const bodySchema = z.object({
  video_id: z.string().min(1),
  x_pct: z.number().min(0).max(100),
  y_pct: z.number().min(0).max(100),
  frame_t: z.number().min(0),
  object_description: z.string().min(1).optional(),
  frame_width: z.number().int().positive().optional(),
  frame_height: z.number().int().positive().optional(),
});

const ERROR_STATUS: Record<MaskCorrectError["code"], number> = {
  invalid_input: 400,
  video_not_found: 404,
  frame_size_probe_failed: 502,
  sam2_api_failed: 502,
  rvm_api_failed: 502,
  low_confidence_mask: 422,
  download_failed: 502,
  upload_failed: 500,
  repo_failed: 500,
};

export async function POST(req: NextRequest): Promise<Response> {
  const requestId = crypto.randomUUID();
  const log = withRequestId(requestId);
  const headers = { "x-request-id": requestId };

  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return NextResponse.json(
      { error: "invalid_input", message: "request body must be JSON" },
      { status: 400, headers },
    );
  }
  const parsed = bodySchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: "invalid_input",
        issues: parsed.error.issues.map((i) => ({
          path: i.path.join("."),
          message: i.message,
        })),
      },
      { status: 400, headers },
    );
  }

  try {
    const out: CorrectMaskOutput = await correctMask(parsed.data);
    log.info(
      {
        video_id: parsed.data.video_id,
        mask_id: out.mask_id,
        click_px: out.click_px,
        bytes: out.storage_key,
      },
      "mask.correct ok",
    );
    return NextResponse.json(out, { headers });
  } catch (err) {
    if (err instanceof MaskCorrectError) {
      const status = ERROR_STATUS[err.code] ?? 500;
      log.warn(
        { code: err.code, message: err.message, video_id: parsed.data.video_id },
        "mask.correct failed",
      );
      return NextResponse.json(
        { error: err.code, message: err.message },
        { status, headers },
      );
    }
    log.error({ err }, "mask.correct unexpected error");
    return NextResponse.json(
      {
        error: "internal_error",
        message: err instanceof Error ? err.message : String(err),
      },
      { status: 500, headers },
    );
  }
}
