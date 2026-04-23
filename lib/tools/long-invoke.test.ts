import { beforeEach, describe, expect, it } from "vitest";

import {
  dispatchTool,
  clearHandlers,
  registerHandler,
  setJobsRepo,
  type DispatchContext,
} from "./dispatch";
import { InMemoryJobsRepo } from "./jobs-repo";
import {
  LONG_JOB_TASK_ID,
  makeTriggerHandlerEntry,
  type LongJobTaskPayload,
} from "./long-invoke";
import type { LongJobMessage } from "./types";

let repo: InMemoryJobsRepo;

beforeEach(() => {
  repo = new InMemoryJobsRepo();
  setJobsRepo(repo);
  clearHandlers();
});

function makeCtx() {
  const events: LongJobMessage[] = [];
  const ctx: DispatchContext = {
    project_id: "p1",
    video_id: "v1",
    request_id: "r1",
    onEvent: (ev) => events.push(ev),
  };
  return { ctx, events };
}

describe("makeTriggerHandlerEntry", () => {
  it("triggers the long-job task with the full payload, stamps trigger_run_id, and returns the task output", async () => {
    const triggerCalls: Array<{ id: string; payload: LongJobTaskPayload }> = [];
    const pollCalls: string[] = [];

    registerHandler(
      "generate_video",
      makeTriggerHandlerEntry("generate_video", "generation", {
        triggerFn: async (id, payload) => {
          triggerCalls.push({ id, payload });
          return { id: "run_123" };
        },
        pollFn: async (id) => {
          pollCalls.push(id);
          return {
            status: "COMPLETED",
            output: {
              video_id: "out1",
              video_url: "supabase://videos/out1.mp4",
              thumb_url: "supabase://thumbs/out1.jpg",
            },
          };
        },
      }),
    );

    const { ctx, events } = makeCtx();
    const res = await dispatchTool(
      "generate_video",
      { prompt: "a woman in a red jacket", duration_s: 8, aspect_ratio: "9:16" },
      ctx,
    );

    expect(res.ok).toBe(true);
    expect(res.result).toMatchObject({
      video_id: "out1",
      video_url: "supabase://videos/out1.mp4",
    });

    // Trigger invocation shape.
    expect(triggerCalls).toHaveLength(1);
    expect(triggerCalls[0].id).toBe(LONG_JOB_TASK_ID);
    expect(triggerCalls[0].payload).toMatchObject({
      job_id: res.job_id,
      tool_name: "generate_video",
      project_id: "p1",
      video_id: "v1",
      request_id: "r1",
    });
    expect(triggerCalls[0].payload.args).toMatchObject({
      prompt: "a woman in a red jacket",
      duration_s: 8,
    });

    // runs.poll called with the run id.
    expect(pollCalls).toEqual(["run_123"]);

    // jobs row captured the trigger_run_id and the final output_url.
    const row = repo.get(res.job_id)!;
    expect(row.trigger_run_id).toBe("run_123");
    expect(row.status).toBe("succeeded");
    expect(row.patch.output_url).toBe("supabase://videos/out1.mp4");
    expect(row.patch.output_video_id).toBe("out1");

    // Dispatcher lifecycle: started + queued stage (from wrapper) + completed.
    expect(events.map((e) => e.event)).toEqual(["started", "stage", "completed"]);
    const queued = events.find((e) => e.event === "stage");
    expect(queued).toMatchObject({ stage: "queued", tool_name: "generate_video" });
  });

  it("propagates trigger run failures as dispatcher-visible errors", async () => {
    registerHandler(
      "edit_region",
      makeTriggerHandlerEntry("edit_region", "kard_editing", {
        triggerFn: async () => ({ id: "run_fail" }),
        pollFn: async () => ({
          status: "FAILED",
          error: { message: "vace timeout" },
        }),
      }),
    );

    const { ctx } = makeCtx();
    const res = await dispatchTool(
      "edit_region",
      {
        video_id: "v1",
        object_description: "red jacket",
        instruction: "make it green",
      },
      ctx,
    );

    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/trigger_run_failed/);
    expect(res.error).toContain("vace timeout");

    const row = repo.get(res.job_id)!;
    expect(row.status).toBe("failed");
    expect(row.trigger_run_id).toBe("run_fail");
  });

  it("surfaces non-COMPLETED terminal statuses (TIMED_OUT, CRASHED, etc.)", async () => {
    registerHandler(
      "generate_video",
      makeTriggerHandlerEntry("generate_video", "generation", {
        triggerFn: async () => ({ id: "run_timeout" }),
        pollFn: async () => ({ status: "TIMED_OUT" }),
      }),
    );
    const { ctx } = makeCtx();
    const res = await dispatchTool(
      "generate_video",
      { prompt: "hi", duration_s: 8, aspect_ratio: "9:16" },
      ctx,
    );
    expect(res.ok).toBe(false);
    expect(res.error).toBe("trigger_run_timed_out");
  });
});
