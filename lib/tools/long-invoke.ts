// Wrapper the /api/chat dispatcher uses for long-running (generation +
// kard_editing) tools. Hands off to the Trigger.dev long-job task, stamps
// `jobs.trigger_run_id`, then subscribes to the run until it reaches a
// terminal status.
//
// The real per-tool work lives inside LONG_HANDLERS and is executed by the
// task in trigger/long-job.ts. This wrapper only:
//   1. emits `stage: "queued"` so the chat surface gets a breadcrumb and the
//      silent-stage rule is satisfied
//   2. triggers the task
//   3. awaits completion via runs.subscribeToRun() — push-based updates from
//      Trigger.dev's websocket bridge. No HTTP poll loop, so we don't pay
//      pollIntervalMs of latency on short jobs.
//
// We use runs.subscribeToRun() rather than tasks.triggerAndWait() because
// this runs in a Next.js API route, not inside another Trigger.dev task —
// triggerAndWait is restricted to task-to-task invocations.

import "server-only";
import { runs, tasks } from "@trigger.dev/sdk";
import type { HandlerContext, HandlerEntry } from "@/lib/tools/dispatch";
import { getJobsRepo } from "@/lib/tools/dispatch";
import type { ToolClass } from "@/lib/tools/types";

export type LongJobTaskPayload = {
  job_id: string;
  tool_name: string;
  args: unknown;
  project_id: string;
  video_id?: string;
  request_id: string;
};

export const LONG_JOB_TASK_ID = "long-job";

export type RunSnapshot = {
  status: string;
  output?: unknown;
  error?: { message: string };
};

const TERMINAL_RUN_STATUSES = new Set([
  "COMPLETED",
  "CANCELED",
  "FAILED",
  "CRASHED",
  "SYSTEM_FAILURE",
  "EXPIRED",
  "TIMED_OUT",
]);

export type LongInvokeOptions = {
  /** Test hook: override tasks.trigger. */
  triggerFn?: (
    id: string,
    payload: LongJobTaskPayload,
  ) => Promise<{ id: string }>;
  /** Test hook: override runs.subscribeToRun. */
  subscribeFn?: (runId: string) => AsyncIterable<RunSnapshot>;
};

async function invokeLongTool(
  name: string,
  args: unknown,
  ctx: HandlerContext,
  opts: LongInvokeOptions = {},
): Promise<unknown> {
  const trigger =
    opts.triggerFn ??
    ((id: string, payload: LongJobTaskPayload) =>
      tasks.trigger(id, payload) as Promise<{ id: string }>);
  const subscribe =
    opts.subscribeFn ??
    ((runId: string) =>
      runs.subscribeToRun(runId) as unknown as AsyncIterable<RunSnapshot>);

  await ctx.emitStage("queued", {
    message: `Queued on Trigger.dev (${name}).`,
  });

  const payload: LongJobTaskPayload = {
    job_id: ctx.job_id,
    tool_name: name,
    args,
    project_id: ctx.project_id,
    video_id: ctx.video_id,
    request_id: ctx.request_id,
  };
  const handle = await trigger(LONG_JOB_TASK_ID, payload);

  // Persist the run id straight away so the FE can cross-reference / resume
  // even before the first stage event lands.
  try {
    await getJobsRepo().setTriggerRunId(ctx.job_id, handle.id);
  } catch {
    // non-fatal — handler events keep flowing
  }

  let last: RunSnapshot | null = null;
  for await (const run of subscribe(handle.id)) {
    last = run;
    if (ctx.signal?.aborted) break;
    if (TERMINAL_RUN_STATUSES.has(run.status)) break;
  }

  if (!last) {
    throw new Error("trigger_run_subscription_empty");
  }
  if (last.status !== "COMPLETED") {
    throw new Error(
      `trigger_run_${last.status.toLowerCase()}${
        last.error?.message ? `:${last.error.message}` : ""
      }`,
    );
  }
  return last.output;
}

/**
 * Build the user-facing handler entry the dispatcher calls for a long tool.
 * Every call goes through invokeLongTool → the Trigger.dev long-job task.
 */
export function makeTriggerHandlerEntry(
  name: string,
  klass: ToolClass,
  opts: LongInvokeOptions = {},
): HandlerEntry {
  return {
    class: klass,
    run: (args, ctx) => invokeLongTool(name, args, ctx, opts),
  };
}

// Exported for tests.
export const __test__ = { invokeLongTool };
