// Tool dispatcher. Single routing point between /api/chat and tool handlers.
//
// Contract (frozen at ORC-2 for the interface; handlers fleshed in ORC-3+):
//   - Every tool call goes through dispatchTool.
//   - Long-running handlers must emit LongJobMessage events via ctx.onEvent.
//   - Sync handlers (fast intelligence / deterministic) return a DispatchResult
//     directly; the dispatcher wraps it with started + completed for the log.
//   - The dispatcher is tool-agnostic: the tool registry decides sync vs long.
//
// ORC-2 ships the interface + a `hello` round-trip stub used by the /api/chat
// smoke test. ORC-3 adds jobs-row creation + per-tool handler routing. ORC-4
// plugs the LongToolHandler interface into Trigger.dev.

import { TOOLS, type ToolName } from "@/lib/tools/schemas";
import type { LongJobMessage, ToolClass } from "@/lib/tools/types";

export type DispatchContext = {
  project_id: string;
  video_id?: string;
  request_id: string;
  onEvent: (ev: LongJobMessage) => void;
  signal?: AbortSignal;
};

export type DispatchResult = {
  ok: boolean;
  job_id: string;
  result?: unknown;
  error?: string;
};

export type SyncHandler = (args: unknown, ctx: DispatchContext) => Promise<unknown>;

type HandlerEntry = {
  class: ToolClass;
  run: SyncHandler;
};

// Internal handler registry. ORC-3 replaces these stubs with real DET / GEN /
// MASK / KARD handlers (or Trigger.dev task invocations for long tools).
const HANDLERS: Partial<Record<ToolName | "hello", HandlerEntry>> = {
  // `hello` is an ORC-only round-trip smoke handler — not a PRD tool, never
  // exposed to the model via toOpenAIToolSchemas(). It exists so curl/tests can
  // exercise the dispatcher without pulling in Replicate or Supabase.
  hello: {
    class: "deterministic",
    run: async (args) => {
      const echo = typeof args === "object" && args !== null ? args : { args };
      return { echo, ts: new Date().toISOString() };
    },
  },
};

export function registerHandler(
  name: ToolName | "hello",
  entry: HandlerEntry,
): void {
  HANDLERS[name] = entry;
}

// Deterministic job_id for smoke tests when no DB is available. ORC-3 will
// overwrite this with the jobs row UUID.
function newJobId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }
  return `job_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

export async function dispatchTool(
  name: string,
  args: unknown,
  ctx: DispatchContext,
): Promise<DispatchResult> {
  const handler = HANDLERS[name as ToolName | "hello"];
  const job_id = newJobId();

  if (!handler) {
    const error = `no_handler_registered:${name}`;
    ctx.onEvent({
      job_id,
      tool_name: name,
      event: "failed",
      message: error,
      ts: new Date().toISOString(),
    });
    return { ok: false, job_id, error };
  }

  // Validate args against the frozen tool schema when this is a PRD tool. `hello`
  // bypasses schema validation because it's an internal smoke handler.
  if (name !== "hello") {
    const registry = TOOLS[name as ToolName];
    if (!registry) {
      const error = `unknown_tool:${name}`;
      ctx.onEvent({
        job_id,
        tool_name: name,
        event: "failed",
        message: error,
        ts: new Date().toISOString(),
      });
      return { ok: false, job_id, error };
    }
    const parsed = registry.input.safeParse(args);
    if (!parsed.success) {
      const error = `invalid_args:${parsed.error.issues.map((i) => i.path.join(".")).join(",")}`;
      ctx.onEvent({
        job_id,
        tool_name: name,
        event: "failed",
        message: error,
        ts: new Date().toISOString(),
      });
      return { ok: false, job_id, error };
    }
    args = parsed.data;
  }

  ctx.onEvent({
    job_id,
    tool_name: name,
    event: "started",
    ts: new Date().toISOString(),
  });

  try {
    const result = await handler.run(args, ctx);
    ctx.onEvent({
      job_id,
      tool_name: name,
      event: "completed",
      ts: new Date().toISOString(),
    });
    return { ok: true, job_id, result };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    ctx.onEvent({
      job_id,
      tool_name: name,
      event: "failed",
      message,
      ts: new Date().toISOString(),
    });
    return { ok: false, job_id, error: message };
  }
}
