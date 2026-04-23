import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";

import { supabaseServer } from "@/lib/clients/supabase";
import { broadcastJobEvent } from "@/lib/tools/realtime";
import type { LongJobMessage } from "@/lib/tools/types";

// Dev-only smoke endpoint for FE-9. Pushes a synthetic LongJobMessage stream
// over Realtime so the browser hook can be exercised without a real
// Trigger.dev offloaded handler.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const bodySchema = z.object({
  job_id: z.string().min(1),
  tool_name: z.string().min(1).default("edit_region"),
  count: z.number().int().min(1).max(20).default(5),
  interval_ms: z.number().int().min(0).max(5_000).default(600),
});

export async function POST(req: NextRequest): Promise<Response> {
  if (process.env.NODE_ENV === "production") {
    return NextResponse.json({ error: "disabled" }, { status: 404 });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }
  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "invalid_request", issues: parsed.error.issues },
      { status: 400 },
    );
  }
  const { job_id, tool_name, count, interval_ms } = parsed.data;

  const stages = ["masking", "keyframe_edit", "propagating", "verifying"];
  const sb = supabaseServer();
  const sent: { event: string; status: string }[] = [];

  for (let i = 0; i < count; i++) {
    const isLast = i === count - 1;
    const stage = stages[Math.min(i, stages.length - 1)];
    const msg: LongJobMessage = isLast
      ? {
          job_id,
          tool_name,
          event: "completed",
          stage: "completed",
          payload: { source: "_dev/broadcast", verify_score: 4.3 },
        }
      : {
          job_id,
          tool_name,
          event: "stage",
          stage,
          pct: Math.round(((i + 1) / count) * 100),
          message: `${stage} via Realtime…`,
        };
    const res = await broadcastJobEvent(sb, msg);
    sent.push({ event: msg.event, status: res.status });
    if (interval_ms > 0 && !isLast) {
      await new Promise((r) => setTimeout(r, interval_ms));
    }
  }

  return NextResponse.json({ ok: true, sent });
}
