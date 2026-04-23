import { describe, expect, it, vi } from "vitest";

import {
  streamJobReconnect,
  type JobSnapshot,
  type JobSubscription,
  type StreamJobReconnectDeps,
} from "./job-stream";
import type { SSEEvent } from "./sse";
import type { LongJobMessage } from "@/lib/tools/types";

function makeCollector() {
  const events: SSEEvent[] = [];
  return { events, send: (e: SSEEvent) => events.push(e) };
}

function snap(partial: Partial<JobSnapshot> & Pick<JobSnapshot, "id">): JobSnapshot {
  return {
    status: "running",
    tool_name: "edit_region",
    stage_logs: [],
    ...partial,
  };
}

function emptySub(): JobSubscription {
  return { close: vi.fn() };
}

describe("streamJobReconnect", () => {
  it("replays every LongJobMessage from stage_logs_json marked with payload.resume=true", async () => {
    const logs: LongJobMessage[] = [
      { job_id: "j1", tool_name: "edit_region", event: "started", ts: "t0" },
      {
        job_id: "j1",
        tool_name: "edit_region",
        event: "stage",
        stage: "masking",
        ts: "t1",
      },
    ];
    const { events, send } = makeCollector();
    const deps: StreamJobReconnectDeps = {
      fetchJob: async () => snap({ id: "j1", stage_logs: logs, status: "succeeded" }),
      subscribe: () => emptySub(),
    };

    await streamJobReconnect({ id: "j1", send, deps });

    expect(events.map((e) => e.type)).toEqual(["job", "job", "done"]);
    const jobs = events.filter((e) => e.type === "job") as Array<{
      type: "job";
      payload: LongJobMessage;
    }>;
    expect(jobs[0].payload.event).toBe("started");
    expect((jobs[0].payload.payload as Record<string, unknown>).resume).toBe(true);
    expect(jobs[1].payload.stage).toBe("masking");
  });

  it("closes immediately if the job is already terminal without subscribing to Realtime", async () => {
    const subscribe = vi.fn(() => emptySub());
    const { events, send } = makeCollector();
    await streamJobReconnect({
      id: "j1",
      send,
      deps: {
        fetchJob: async () =>
          snap({ id: "j1", status: "failed", stage_logs: [] }),
        subscribe,
      },
    });
    expect(subscribe).not.toHaveBeenCalled();
    expect(events.map((e) => e.type)).toEqual(["done"]);
  });

  it("forwards live broadcasts as SSE job events until a terminal event arrives", async () => {
    let handler: ((m: LongJobMessage) => void) | null = null;
    const closeSpy = vi.fn();
    const deps: StreamJobReconnectDeps = {
      fetchJob: async () => snap({ id: "j1", status: "running", stage_logs: [] }),
      subscribe: (_id, { onEvent }) => {
        handler = onEvent;
        return { close: closeSpy };
      },
    };
    const { events, send } = makeCollector();
    const pending = streamJobReconnect({ id: "j1", send, deps });
    // Let the subscribe Promise land.
    await Promise.resolve();
    expect(handler).toBeTruthy();

    handler!({
      job_id: "j1",
      tool_name: "edit_region",
      event: "stage",
      stage: "propagating",
      pct: 50,
    });
    handler!({
      job_id: "j1",
      tool_name: "edit_region",
      event: "completed",
      ts: "tZ",
    });
    await pending;

    expect(events.map((e) => e.type)).toEqual(["job", "job", "done"]);
    expect(closeSpy).toHaveBeenCalled();
  });

  it("treats a failed broadcast as terminal", async () => {
    let handler: ((m: LongJobMessage) => void) | null = null;
    const deps: StreamJobReconnectDeps = {
      fetchJob: async () => snap({ id: "j1", status: "running", stage_logs: [] }),
      subscribe: (_id, { onEvent }) => {
        handler = onEvent;
        return { close: () => {} };
      },
    };
    const { events, send } = makeCollector();
    const pending = streamJobReconnect({ id: "j1", send, deps });
    await Promise.resolve();
    handler!({
      job_id: "j1",
      tool_name: "edit_region",
      event: "failed",
      message: "vace timeout",
    });
    await pending;

    const job = events.find((e) => e.type === "job") as {
      type: "job";
      payload: LongJobMessage;
    };
    expect(job.payload.event).toBe("failed");
    expect(events[events.length - 1].type).toBe("done");
  });

  it("emits error + done when the job id is unknown", async () => {
    const { events, send } = makeCollector();
    await streamJobReconnect({
      id: "nope",
      send,
      deps: {
        fetchJob: async () => null,
        subscribe: () => emptySub(),
      },
    });
    expect(events[0]).toMatchObject({
      type: "error",
      message: "job_not_found:nope",
    });
    expect(events[events.length - 1].type).toBe("done");
  });

  it("surfaces subscribe() failures as SSE errors without hanging", async () => {
    const deps: StreamJobReconnectDeps = {
      fetchJob: async () => snap({ id: "j1", status: "running", stage_logs: [] }),
      subscribe: () => {
        throw new Error("realtime unreachable");
      },
    };
    const { events, send } = makeCollector();
    await streamJobReconnect({ id: "j1", send, deps });
    expect(events.some((e) => e.type === "error")).toBe(true);
    expect(events[events.length - 1].type).toBe("done");
  });

  it("closes the subscription when the client aborts mid-stream", async () => {
    const closeSpy = vi.fn();
    const deps: StreamJobReconnectDeps = {
      fetchJob: async () => snap({ id: "j1", status: "running", stage_logs: [] }),
      subscribe: () => ({ close: closeSpy }),
    };
    const ctl = new AbortController();
    const { send } = makeCollector();
    const pending = streamJobReconnect({
      id: "j1",
      send,
      signal: ctl.signal,
      deps,
    });
    await Promise.resolve();
    ctl.abort();
    await pending;
    expect(closeSpy).toHaveBeenCalled();
  });

  it("awaits async subscribe() results before plugging them in", async () => {
    let handler: ((m: LongJobMessage) => void) | null = null;
    const deps: StreamJobReconnectDeps = {
      fetchJob: async () => snap({ id: "j1", status: "running", stage_logs: [] }),
      subscribe: (_id, { onEvent }) =>
        new Promise<JobSubscription>((resolve) => {
          handler = onEvent;
          setTimeout(() => resolve({ close: () => {} }), 0);
        }),
    };
    const { events, send } = makeCollector();
    const pending = streamJobReconnect({ id: "j1", send, deps });
    await new Promise((r) => setTimeout(r, 5));
    handler!({
      job_id: "j1",
      tool_name: "edit_region",
      event: "completed",
    });
    await pending;
    expect(events[events.length - 1].type).toBe("done");
  });
});
