import { NextResponse } from "next/server";
import { withRequestId } from "@/lib/log";

export async function GET() {
  const requestId = crypto.randomUUID();
  const log = withRequestId(requestId);
  log.info({ route: "/api/health" }, "health check");
  return NextResponse.json(
    { ok: true, ts: new Date().toISOString(), requestId },
    { headers: { "x-request-id": requestId } },
  );
}
