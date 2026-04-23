// Shared types for DET handlers (DET-2..DET-11).
// These fit the LongToolHandler shape ORC-4 is introducing: the dispatcher
// calls `handler(params, ctx)` where ctx is {job_id, tool_name, emit}.
// Until ORC-4 lands, call sites build ctx directly — the signature will not
// change when the dispatcher is wired.

import type { EmitEvent } from "@/lib/det/ffmpeg";

export type HandlerContext = {
  /** Required for DB-backed event streaming; optional for direct invocations. */
  job_id?: string;
  /** Logical tool name (matches TOOLS[name].name). */
  tool_name: string;
  /** Event emitter (usually jobLogEmitter({job_id, tool_name}) from job-log.ts). */
  emit?: EmitEvent;
};
