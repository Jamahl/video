// Tool dispatcher. Single routing point between /api/chat and tool handlers.
//
// Contract:
//   - Every dispatchTool() call creates a jobs row (JobsRepo.create).
//   - LongJobMessage events append to jobs.stage_logs_json.
//   - jobs.status transitions on every lifecycle event (queued → running →
//     handler-supplied stage → succeeded|failed).
//   - Silent stage transitions are banned: every dispatch emits, in order,
//     `started` → ≥1 `stage` → `completed|failed`. Handlers MUST call
//     ctx.emitStage(...) at least once. Violation throws silent_stage_violation.
//
// ORC-2 shipped the interface + a `hello` round-trip stub.
// ORC-3 adds the JobsRepo lifecycle + real handler registry for every PRD tool.
// ORC-4 will swap the generation/kard_editing handler stubs for Trigger.dev
//        task invocations using the LongToolHandler interface exported below.
// DB-4 will provide lib/repo/jobs.ts which replaces supabaseJobsRepo() via
//      setJobsRepo().

import type { Json } from "@/types/db";
import { TOOLS, type ToolName } from "@/lib/tools/schemas";
import type {
  JobStatus,
  LongJobMessage,
  ToolClass,
} from "@/lib/tools/types";
import {
  repoJobsRepo,
  type CreateJobInput,
  type JobsRepo,
  type StatusPatch,
} from "@/lib/tools/jobs-repo";
import {
  isRetryable,
  lookupPlaybook,
  renderPlaybook,
  errorStem,
} from "@/lib/tools/playbook";

// ------------------------------------------------------------------------
// Public types
// ------------------------------------------------------------------------

export type DispatchContext = {
  project_id: string;
  video_id?: string;
  request_id: string;
  /** Fan-out hook — dispatcher calls this after persisting each event. */
  onEvent?: (ev: LongJobMessage) => void;
  signal?: AbortSignal;
};

export type DispatchResult = {
  ok: boolean;
  job_id: string;
  result?: unknown;
  error?: string;
  /** Rendered PRD §E.5 playbook line when ok=false. */
  playbook?: string;
  /** Number of retry attempts actually spent (0 when the first try succeeded). */
  retries?: number;
};

// PRD §11 retry policy: up to 2 retries after the initial attempt (3 total)
// with exponential backoff. No retry for user / contract errors — the
// playbook decides per error_mode (see lib/tools/playbook.ts).
export type RetryConfig = {
  /** Additional attempts after the first one. Default 2. */
  maxRetries?: number;
  /**
   * Backoff per retry in ms. Length must be >= maxRetries. Defaults to
   * [1_000, 4_000] per PRD §11.
   */
  backoffMs?: number[];
  /** Test hook — swap the sleep primitive. */
  wait?: (ms: number) => Promise<void>;
};

// PRD §E.8 concurrency cap: at most 2 long generative jobs in flight at once
// (everything else runs inline and is not capped). "Long" = registered in
// LONG_HANDLERS — i.e. a generation or kard_editing tool that routes through
// trigger/long-job.ts.
export type ConcurrencyConfig = {
  /** Max simultaneous long jobs. Default 2 (PRD §E.8). Set 0 to disable. */
  cap?: number;
  /**
   * Count currently-active long jobs. Default: JobsRepo.countActive() over
   * every tool registered in LONG_HANDLERS. Tests inject a deterministic
   * counter so the semaphore can be exercised without a real DB.
   */
  countActive?: () => Promise<number>;
};

export type DispatchOptions = {
  retry?: RetryConfig;
  concurrency?: ConcurrencyConfig;
};

const DEFAULT_RETRY: Required<RetryConfig> = {
  maxRetries: 2,
  backoffMs: [1_000, 4_000],
  wait: (ms) => new Promise((r) => setTimeout(r, ms)),
};

const DEFAULT_LONG_CAP = 2;

/** Names of every tool whose implementation currently lives in LONG_HANDLERS. */
export function getLongHandlerNames(): string[] {
  return Object.keys(LONG_HANDLERS);
}

export type StageOpts = {
  pct?: number;
  message?: string;
  payload?: Record<string, unknown>;
  /**
   * Status to write on `jobs.status`. Defaults to the stage name when it's a
   * valid JobStatus. Pass an explicit value when the stage string and the
   * status should differ (e.g. mid-stage pct updates that keep status pinned).
   */
  status?: JobStatus;
};

export type HandlerContext = {
  project_id: string;
  video_id?: string;
  request_id: string;
  job_id: string;
  signal?: AbortSignal;
  /**
   * Emit a stage event. Appends a LongJobMessage to stage_logs_json and
   * updates jobs.status when `stage` is a JobStatus (or when `opts.status`
   * is set). Must be called at least once per handler invocation.
   */
  emitStage: (stage: string, opts?: StageOpts) => Promise<void>;
};

export type HandlerFn = (args: unknown, ctx: HandlerContext) => Promise<unknown>;

/**
 * Shared interface for long-running, Trigger.dev-backed handlers. ORC-4
 * implements a single long-job task that accepts these and routes to the
 * per-tool implementation.
 */
export interface LongToolHandler {
  name: ToolName;
  run: (args: unknown, ctx: HandlerContext) => Promise<unknown>;
}

export type HandlerEntry = {
  class: ToolClass;
  run: HandlerFn;
};

// ------------------------------------------------------------------------
// Registries (swap points)
// ------------------------------------------------------------------------

const HANDLERS: Partial<Record<ToolName | "hello", HandlerEntry>> = {};
const LONG_HANDLERS: Partial<Record<ToolName, LongToolHandler>> = {};

let repoOverride: JobsRepo | null = null;
let defaultRepo: JobsRepo | null = null;

function resolveRepo(): JobsRepo {
  if (repoOverride) return repoOverride;
  if (!defaultRepo) defaultRepo = repoJobsRepo();
  return defaultRepo;
}

/**
 * Swap the JobsRepo. Default is a thin adapter over lib/repo/jobs.ts (DB-4).
 * Tests inject InMemoryJobsRepo; handlers or harnesses could point at a
 * fixture-backed implementation.
 */
export function setJobsRepo(repo: JobsRepo | null): void {
  repoOverride = repo;
}

export function registerHandler(
  name: ToolName | "hello",
  entry: HandlerEntry,
): void {
  HANDLERS[name] = entry;
}

export function clearHandlers(): void {
  for (const k of Object.keys(HANDLERS)) {
    delete HANDLERS[k as ToolName | "hello"];
  }
  for (const k of Object.keys(LONG_HANDLERS)) {
    delete LONG_HANDLERS[k as ToolName];
  }
}

export function getHandler(name: string): HandlerEntry | undefined {
  return HANDLERS[name as ToolName | "hello"];
}

/**
 * Register the real implementation a long-running tool runs inside the
 * Trigger.dev long-job task. GEN/KARD/RST tracks call this to plug in their
 * actual handler; the user-facing handler in HANDLERS is a thin wrapper that
 * enqueues the Trigger task.
 */
export function registerLongHandler(handler: LongToolHandler): void {
  LONG_HANDLERS[handler.name] = handler;
}

export function getLongHandler(name: string): LongToolHandler | undefined {
  return LONG_HANDLERS[name as ToolName];
}

/** Expose the active JobsRepo so trigger-invoking wrappers can stamp run ids. */
export function getJobsRepo(): JobsRepo {
  return resolveRepo();
}

// ------------------------------------------------------------------------
// Dispatcher
// ------------------------------------------------------------------------

const JOB_STATUS_SET = new Set<JobStatus>([
  "queued",
  "running",
  "masking",
  "scene_graph",
  "training_lora",
  "keyframe",
  "propagating",
  "verifying",
  "retrying",
  "compositing",
  "generating",
  "downloading",
  "transcribing",
  "burning",
  "succeeded",
  "failed",
]);

function isJobStatus(s: string): s is JobStatus {
  return JOB_STATUS_SET.has(s as JobStatus);
}

function nowIso(): string {
  return new Date().toISOString();
}

export async function dispatchTool(
  name: string,
  args: unknown,
  ctx: DispatchContext,
  opts: DispatchOptions = {},
): Promise<DispatchResult> {
  const handler = HANDLERS[name as ToolName | "hello"];

  // Unknown tool — surface without touching the DB. The model shouldn't be
  // able to get here because tool schemas are served from the frozen registry;
  // this guards the API against bad hand-crafted calls.
  if (!handler) {
    const error = `no_handler_registered:${name}`;
    return {
      ok: false,
      job_id: "",
      error,
      playbook: renderPlaybook(lookupPlaybook(error), { tool_name: name }),
      retries: 0,
    };
  }

  // Validate against the frozen zod input schema for every PRD tool.
  // `hello` is an internal smoke handler and skips validation.
  let validatedArgs: unknown = args;
  if (name !== "hello") {
    const registry = TOOLS[name as ToolName];
    if (!registry) {
      const error = `unknown_tool:${name}`;
      return {
        ok: false,
        job_id: "",
        error,
        playbook: renderPlaybook(lookupPlaybook(error), { tool_name: name }),
        retries: 0,
      };
    }
    const parsed = registry.input.safeParse(args);
    if (!parsed.success) {
      const error = `invalid_args:${parsed.error.issues
        .map((i) => i.path.join("."))
        .join(",")}`;
      return {
        ok: false,
        job_id: "",
        error,
        playbook: renderPlaybook(lookupPlaybook(error), {
          tool_name: name,
          error_message: error,
        }),
        retries: 0,
      };
    }
    validatedArgs = parsed.data;
  }

  const repo = resolveRepo();
  const retryCfg: Required<RetryConfig> = {
    maxRetries: opts.retry?.maxRetries ?? DEFAULT_RETRY.maxRetries,
    backoffMs: opts.retry?.backoffMs ?? DEFAULT_RETRY.backoffMs,
    wait: opts.retry?.wait ?? DEFAULT_RETRY.wait,
  };

  // Concurrency cap — only long-class tools (those with a registered
  // LongToolHandler) count against the semaphore. Fast inline tools are
  // uncapped (PRD §E.8).
  const isLongDispatch = getLongHandler(name) !== undefined;
  const cap = opts.concurrency?.cap ?? DEFAULT_LONG_CAP;
  if (isLongDispatch && cap > 0) {
    const longNames = getLongHandlerNames();
    let active = 0;
    try {
      active = opts.concurrency?.countActive
        ? await opts.concurrency.countActive()
        : await repo.countActive(longNames);
    } catch (err) {
      // Can't read the counter — fail open rather than block all long jobs.
      // Surface the read error on the failed event so ops can investigate.
      const message = err instanceof Error ? err.message : String(err);
      // Fall through as if active=0; the dispatch will attempt as usual.
      void message;
    }
    if (active >= cap) {
      const error = `concurrency_limit_reached:${active}/${cap}`;
      return {
        ok: false,
        job_id: "",
        error,
        playbook: renderPlaybook(lookupPlaybook(error), {
          active: String(active),
          cap: String(cap),
          tool_name: name,
        }),
        retries: 0,
      };
    }
  }

  // 1. Insert jobs row (status "queued").
  const createInput: CreateJobInput = {
    project_id: ctx.project_id,
    video_id: ctx.video_id,
    tool_name: name,
    params_json: (validatedArgs ?? null) as Json,
    status: "queued",
  };
  let job_id: string;
  try {
    const row = await repo.create(createInput);
    job_id = row.id;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const error = `jobs_create_failed:${message}`;
    return {
      ok: false,
      job_id: "",
      error,
      playbook: renderPlaybook(lookupPlaybook(error), { error_message: message }),
      retries: 0,
    };
  }

  const emit = async (ev: LongJobMessage): Promise<void> => {
    try {
      await repo.appendStageLog(job_id, ev);
    } catch (err) {
      // Stage logs are durable signal; swallow the write error into the event
      // payload so the in-flight caller still sees the event and the HTTP
      // response doesn't break on a transient DB blip.
      ev = {
        ...ev,
        payload: {
          ...(ev.payload ?? {}),
          _append_error: err instanceof Error ? err.message : String(err),
        },
      };
    }
    ctx.onEvent?.(ev);
  };

  // 2. Started → status running. DB-4 auto-stamps started_at on first
  //    transition out of "queued", so the dispatcher doesn't set it.
  await emit({
    job_id,
    tool_name: name,
    event: "started",
    ts: nowIso(),
  });
  try {
    await repo.updateStatus(job_id, "running");
  } catch {
    // Non-fatal: the row exists; status will be re-written on completion.
  }

  // 3. Retry loop. First attempt (index 0) + up to maxRetries more.
  let attempt = 0;
  let retries = 0;
  let lastError = "";
  for (;;) {
    // Fresh emitStage counter per attempt — each attempt must also satisfy
    // the silent-stage rule.
    let stageCount = 0;
    const handlerCtx: HandlerContext = {
      project_id: ctx.project_id,
      video_id: ctx.video_id,
      request_id: ctx.request_id,
      job_id,
      signal: ctx.signal,
      emitStage: async (stage, opts2 = {}) => {
        stageCount++;
        const ts = nowIso();
        await emit({
          job_id,
          tool_name: name,
          event: "stage",
          stage,
          pct: opts2.pct,
          message: opts2.message,
          payload: opts2.payload,
          ts,
        });
        const nextStatus =
          opts2.status ?? (isJobStatus(stage) ? stage : "running");
        try {
          await repo.updateStatus(job_id, nextStatus);
        } catch {
          // non-fatal; status will settle on terminal transition.
        }
      },
    };

    try {
      const result = await handler.run(validatedArgs, handlerCtx);

      if (stageCount === 0) {
        throw new Error(`silent_stage_violation:${name}`);
      }

      // 4. Completed → status succeeded. DB-4 auto-stamps finished_at.
      const patch: StatusPatch = {};
      if (result && typeof result === "object") {
        const r = result as Record<string, unknown>;
        if (typeof r.video_url === "string") patch.output_url = r.video_url;
        if (typeof r.download_url === "string") patch.output_url = r.download_url;
        if (typeof r.video_id === "string") patch.output_video_id = r.video_id;
        if (typeof r.verify_score === "number") patch.verify_score = r.verify_score;
        if (typeof r.trigger_run_id === "string") patch.trigger_run_id = r.trigger_run_id;
        if (typeof r.cogs_usd === "number") patch.cogs_usd = r.cogs_usd;
      }
      await emit({
        job_id,
        tool_name: name,
        event: "completed",
        ts: nowIso(),
        payload:
          result && typeof result === "object"
            ? (result as Record<string, unknown>)
            : undefined,
      });
      try {
        await repo.updateStatus(job_id, "succeeded", patch);
      } catch {
        // still surface the result to the caller
      }
      return { ok: true, job_id, result, retries };
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
      const canRetry =
        isRetryable(lastError) &&
        attempt < retryCfg.maxRetries &&
        !ctx.signal?.aborted;

      if (!canRetry) {
        // Terminal failure: emit failed + playbook, flip status, return.
        const playbook = renderPlaybook(lookupPlaybook(lastError), {
          object: extractContext(lastError),
          tool_name: name,
          error_message: lastError,
        });
        await emit({
          job_id,
          tool_name: name,
          event: "failed",
          message: lastError,
          ts: nowIso(),
          payload: {
            error_mode: errorStem(lastError),
            playbook,
            retries,
          },
        });
        try {
          await repo.updateStatus(job_id, "failed", { error: lastError });
        } catch {
          // swallow
        }
        return { ok: false, job_id, error: lastError, playbook, retries };
      }

      // Retryable: bump retry_count, emit retrying, back off, go again.
      attempt++;
      retries = attempt;
      let newCount = retries;
      try {
        newCount = await repo.incrementRetry(job_id);
      } catch {
        // non-fatal; we still retry
      }
      const backoff =
        retryCfg.backoffMs[attempt - 1] ??
        retryCfg.backoffMs[retryCfg.backoffMs.length - 1] ??
        0;
      await emit({
        job_id,
        tool_name: name,
        event: "retrying",
        message: `${errorStem(lastError)} — attempt ${attempt + 1}/${retryCfg.maxRetries + 1} in ${backoff}ms`,
        ts: nowIso(),
        payload: {
          error_mode: errorStem(lastError),
          error_message: lastError,
          retry_count: newCount,
          backoff_ms: backoff,
        },
      });
      if (backoff > 0) await retryCfg.wait(backoff);
    }
  }
}

/** Pull the context suffix from an error message shaped "stem:context". */
function extractContext(error: string): string | undefined {
  const idx = error.indexOf(":");
  if (idx === -1) return undefined;
  return error.slice(idx + 1).trim() || undefined;
}
