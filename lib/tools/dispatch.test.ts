import { beforeEach, describe, expect, it } from "vitest";

import {
  clearHandlers,
  dispatchTool,
  registerHandler,
  setJobsRepo,
  type DispatchContext,
  type HandlerContext,
} from "./dispatch";
import { InMemoryJobsRepo } from "./jobs-repo";
import type { LongJobMessage } from "./types";

// Tests use zero backoff so the retry loop completes synchronously. The real
// dispatcher ships with 1s / 4s backoff per PRD §11.
const NO_BACKOFF = { retry: { backoffMs: [0, 0, 0], wait: async () => {} } };

function makeCtx(repo: InMemoryJobsRepo) {
  const events: LongJobMessage[] = [];
  const ctx: DispatchContext = {
    project_id: "p1",
    video_id: "v1",
    request_id: "r1",
    onEvent: (ev) => events.push(ev),
  };
  return { ctx, events, repo };
}

let repo: InMemoryJobsRepo;

beforeEach(() => {
  repo = new InMemoryJobsRepo();
  setJobsRepo(repo);
  clearHandlers();
});

describe("dispatchTool — full lifecycle", () => {
  it("creates a jobs row, appends started → stage → completed, transitions status to succeeded", async () => {
    registerHandler("hello", {
      class: "deterministic",
      run: async (args, ctx: HandlerContext) => {
        await ctx.emitStage("running", { message: "ok" });
        return { echo: args };
      },
    });
    const { ctx, events } = makeCtx(repo);

    const res = await dispatchTool("hello", { a: 1 }, ctx);

    expect(res.ok).toBe(true);
    expect(res.job_id).toBeTruthy();
    expect(res.result).toMatchObject({ echo: { a: 1 } });

    // jobs row
    const row = repo.get(res.job_id)!;
    expect(row.project_id).toBe("p1");
    expect(row.video_id).toBe("v1");
    expect(row.tool_name).toBe("hello");
    expect(row.params_json).toEqual({ a: 1 });
    expect(row.status).toBe("succeeded");
    // DB-4 auto-stamps started_at + finished_at, mirrored by InMemoryJobsRepo.
    expect(row.started_at).toBeTruthy();
    expect(row.finished_at).toBeTruthy();

    // stage_logs_json ordering
    const logs = row.stage_logs_json.map((e) => e.event);
    expect(logs).toEqual(["started", "stage", "completed"]);
    for (const ev of row.stage_logs_json) {
      expect(ev.job_id).toBe(res.job_id);
      expect(ev.tool_name).toBe("hello");
      expect(ev.ts).toBeTruthy();
    }
    // onEvent fan-out received the same events
    expect(events.map((e) => e.event)).toEqual(["started", "stage", "completed"]);
  });

  it("maps stage names to JobStatus when they match the frozen enum", async () => {
    registerHandler("mask_object", {
      class: "intelligence",
      run: async (_args, ctx: HandlerContext) => {
        await ctx.emitStage("masking", { pct: 30 });
        await ctx.emitStage("verifying");
        return {
          mask_id: "m1",
          mask_url: "supabase://masks/m1.png",
          quality_score: 0.9,
          coverage_frames: 10,
        };
      },
    });
    const { ctx } = makeCtx(repo);

    const res = await dispatchTool(
      "mask_object",
      { video_id: "v1", object_description: "red jacket" },
      ctx,
    );

    expect(res.ok).toBe(true);
    const row = repo.get(res.job_id)!;
    // Final status still succeeded, but stage rows recorded masking + verifying.
    expect(row.status).toBe("succeeded");
    const stageEvents = row.stage_logs_json.filter((e) => e.event === "stage");
    expect(stageEvents.map((e) => e.stage)).toEqual(["masking", "verifying"]);
  });

  it("marks the job failed + surfaces error when the handler throws (retries disabled)", async () => {
    registerHandler("hello", {
      class: "deterministic",
      run: async (_args, ctx: HandlerContext) => {
        await ctx.emitStage("running");
        throw new Error("boom");
      },
    });
    const { ctx } = makeCtx(repo);
    const res = await dispatchTool("hello", {}, ctx, {
      retry: { maxRetries: 0 },
    });

    expect(res.ok).toBe(false);
    expect(res.error).toBe("boom");
    expect(res.retries).toBe(0);

    const row = repo.get(res.job_id)!;
    expect(row.status).toBe("failed");
    expect(row.patch.error).toBe("boom");
    expect(row.finished_at).toBeTruthy();
    expect(row.stage_logs_json.map((e) => e.event)).toEqual([
      "started",
      "stage",
      "failed",
    ]);
  });

  it("enforces the no-silent-stage rule: handler that never calls emitStage fails without retry", async () => {
    registerHandler("hello", {
      class: "deterministic",
      run: async () => ({ silent: true }),
    });
    const { ctx } = makeCtx(repo);
    const res = await dispatchTool("hello", {}, ctx, NO_BACKOFF);

    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/silent_stage_violation:hello/);
    // silent_stage_violation is NOT retryable — attempt count stays 0.
    expect(res.retries).toBe(0);
    const row = repo.get(res.job_id)!;
    expect(row.status).toBe("failed");
    // stage_logs_json captures started + failed (no stage event was emitted).
    expect(row.stage_logs_json.map((e) => e.event)).toEqual(["started", "failed"]);
  });

  it("rejects invalid args against the frozen tool schema without creating a jobs row", async () => {
    registerHandler("trim", {
      class: "deterministic",
      run: async (_a, ctx) => {
        await ctx.emitStage("running");
        return { video_id: "v1", video_url: "supabase://videos/v1.mp4" };
      },
    });
    const { ctx } = makeCtx(repo);
    // Missing start_s and end_s violates trimInput zod schema.
    const res = await dispatchTool("trim", { video_id: "v1" }, ctx);

    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/invalid_args/);
    expect(repo.list()).toHaveLength(0);
  });

  it("rejects unknown tool names and unknown handlers without creating a jobs row", async () => {
    const { ctx } = makeCtx(repo);
    const res = await dispatchTool("not_a_tool", {}, ctx);

    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/no_handler_registered|unknown_tool/);
    expect(repo.list()).toHaveLength(0);
  });

  it("captures output_url and output_video_id onto the jobs row patch when handler result has them", async () => {
    registerHandler("trim", {
      class: "deterministic",
      run: async (_a, ctx) => {
        await ctx.emitStage("running");
        return {
          video_id: "v2",
          video_url: "supabase://videos/v2.mp4",
        };
      },
    });
    const { ctx } = makeCtx(repo);
    const res = await dispatchTool(
      "trim",
      { video_id: "v1", start_s: 0, end_s: 5 },
      ctx,
    );

    expect(res.ok).toBe(true);
    const row = repo.get(res.job_id)!;
    expect(row.patch.output_url).toBe("supabase://videos/v2.mp4");
    expect(row.patch.output_video_id).toBe("v2");
  });
});

describe("default handler registry", () => {
  it("covers every PRD tool so /api/chat never returns no_handler_registered", async () => {
    // Force reset so this test owns the state, then re-import default handlers.
    clearHandlers();
    const { registerDefaultHandlers } = await import("./handlers");
    registerDefaultHandlers(true);

    const { TOOL_NAMES } = await import("./schemas");
    const { getHandler } = await import("./dispatch");
    for (const name of TOOL_NAMES) {
      expect(getHandler(name)).toBeTruthy();
    }
    expect(getHandler("hello")).toBeTruthy();
  });

  it("stub tool handlers still emit the silent-stage-safe pattern before failing with handler_not_implemented", async () => {
    clearHandlers();
    const { registerDefaultHandlers } = await import("./handlers");
    registerDefaultHandlers(true);
    const { ctx } = makeCtx(repo);
    const res = await dispatchTool(
      "describe_video",
      { video_id: "v1", detail: "brief" },
      ctx,
    );

    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/handler_not_implemented:describe_video/);

    const row = repo.get(res.job_id)!;
    expect(row.status).toBe("failed");
    const events = row.stage_logs_json.map((e) => e.event);
    expect(events).toEqual(["started", "stage", "failed"]);
  });

  it("hello stub still round-trips under the default registry (ORC-2 smoke contract)", async () => {
    clearHandlers();
    const { registerDefaultHandlers } = await import("./handlers");
    registerDefaultHandlers(true);
    const { ctx } = makeCtx(repo);
    const res = await dispatchTool("hello", { name: "caveman" }, ctx);
    expect(res.ok).toBe(true);
    expect(res.result).toMatchObject({ echo: { name: "caveman" } });
    const row = repo.get(res.job_id)!;
    expect(row.status).toBe("succeeded");
  });
});

describe("dispatchTool — retry loop (ORC-7, PRD §11)", () => {
  it("retries up to 2 times on retryable throws, marks failed on the third attempt", async () => {
    const waits: number[] = [];
    let calls = 0;
    registerHandler("hello", {
      class: "deterministic",
      run: async (_args, ctx: HandlerContext) => {
        calls++;
        await ctx.emitStage("running");
        // sam2_api_failed is a retryable PRD error mode.
        throw new Error(`sam2_api_failed:attempt_${calls}`);
      },
    });
    const { ctx } = makeCtx(repo);

    const res = await dispatchTool("hello", {}, ctx, {
      retry: {
        maxRetries: 2,
        backoffMs: [1_000, 4_000],
        wait: async (ms) => {
          waits.push(ms);
        },
      },
    });

    expect(res.ok).toBe(false);
    expect(res.retries).toBe(2);
    expect(res.error).toMatch(/^sam2_api_failed/);
    expect(calls).toBe(3);
    expect(waits).toEqual([1_000, 4_000]);

    const row = repo.get(res.job_id)!;
    expect(row.status).toBe("failed");
    expect(row.retry_count).toBe(2);

    // stage_logs_json records the full lifecycle:
    //   started → stage → retrying → stage → retrying → stage → failed
    expect(row.stage_logs_json.map((e) => e.event)).toEqual([
      "started",
      "stage",
      "retrying",
      "stage",
      "retrying",
      "stage",
      "failed",
    ]);

    // Every retrying event carries backoff + retry_count metadata for the FE.
    const retrying = row.stage_logs_json.filter((e) => e.event === "retrying");
    expect(retrying).toHaveLength(2);
    expect(retrying[0].payload).toMatchObject({
      error_mode: "sam2_api_failed",
      backoff_ms: 1_000,
      retry_count: 1,
    });
    expect(retrying[1].payload).toMatchObject({
      error_mode: "sam2_api_failed",
      backoff_ms: 4_000,
      retry_count: 2,
    });

    // Terminal failed event carries the rendered playbook line + error_mode.
    const failed = row.stage_logs_json[row.stage_logs_json.length - 1];
    expect(failed.payload).toMatchObject({
      error_mode: "sam2_api_failed",
    });
    expect(res.playbook).toBeTruthy();
  });

  it("returns immediately with ok=true when a retry attempt succeeds", async () => {
    let calls = 0;
    registerHandler("hello", {
      class: "deterministic",
      run: async (_args, ctx: HandlerContext) => {
        calls++;
        await ctx.emitStage("running");
        if (calls < 2) throw new Error("vace_failed:transient");
        return { ok: true };
      },
    });
    const { ctx } = makeCtx(repo);

    const res = await dispatchTool("hello", {}, ctx, NO_BACKOFF);
    expect(res.ok).toBe(true);
    expect(res.retries).toBe(1);
    expect(calls).toBe(2);
    const row = repo.get(res.job_id)!;
    expect(row.status).toBe("succeeded");
    expect(row.retry_count).toBe(1);
    // Each retry event between attempts preserves no-silent-stage per attempt.
    const events = row.stage_logs_json.map((e) => e.event);
    expect(events).toEqual([
      "started",
      "stage",
      "retrying",
      "stage",
      "completed",
    ]);
  });

  it("does NOT retry non-retryable errors (PRD §E.5 user/contract failures)", async () => {
    let calls = 0;
    registerHandler("hello", {
      class: "deterministic",
      run: async (_args, ctx: HandlerContext) => {
        calls++;
        await ctx.emitStage("running");
        // object_not_found is a user-facing error per §E.5; no auto-retry.
        throw new Error("object_not_found:red jacket");
      },
    });
    const { ctx } = makeCtx(repo);

    const res = await dispatchTool("hello", {}, ctx, NO_BACKOFF);
    expect(res.ok).toBe(false);
    expect(calls).toBe(1);
    expect(res.retries).toBe(0);
    expect(res.playbook).toContain("red jacket");
    const row = repo.get(res.job_id)!;
    expect(row.status).toBe("failed");
    expect(row.retry_count).toBe(0);
    expect(row.stage_logs_json.map((e) => e.event)).toEqual([
      "started",
      "stage",
      "failed",
    ]);
  });

  it("surfaces the §E.5 playbook line on pre-DB failures too (unknown tool)", async () => {
    const { ctx } = makeCtx(repo);
    const res = await dispatchTool("not_a_tool", {}, ctx, NO_BACKOFF);
    expect(res.ok).toBe(false);
    expect(res.playbook).toBeTruthy();
    expect(res.retries).toBe(0);
  });

  it("aborts the retry loop on ctx.signal.abort without burning the remaining attempts", async () => {
    const ac = new AbortController();
    let calls = 0;
    registerHandler("hello", {
      class: "deterministic",
      run: async (_args, ctx: HandlerContext) => {
        calls++;
        await ctx.emitStage("running");
        if (calls === 1) ac.abort();
        throw new Error("mask_failed:transient");
      },
    });
    const ctx: DispatchContext = {
      project_id: "p1",
      video_id: "v1",
      request_id: "r1",
      signal: ac.signal,
    };

    const res = await dispatchTool("hello", {}, ctx, NO_BACKOFF);
    expect(res.ok).toBe(false);
    expect(calls).toBe(1);
    expect(res.retries).toBe(0);
  });
});
