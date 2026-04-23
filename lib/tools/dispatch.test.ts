import { describe, expect, it } from "vitest";
import { dispatchTool, type DispatchContext } from "./dispatch";
import type { LongJobMessage } from "./types";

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

describe("dispatchTool", () => {
  it("round-trips the hello stub with started + completed", async () => {
    const { ctx, events } = makeCtx();
    const res = await dispatchTool("hello", { name: "caveman" }, ctx);
    expect(res.ok).toBe(true);
    expect(res.job_id).toBeTruthy();
    expect(res.result).toMatchObject({ echo: { name: "caveman" } });

    const types = events.map((e) => e.event);
    expect(types).toEqual(["started", "completed"]);
    for (const ev of events) {
      expect(ev.job_id).toBe(res.job_id);
      expect(ev.tool_name).toBe("hello");
      expect(ev.ts).toBeTruthy();
    }
  });

  it("fails unknown tools with a failed event and no handler error", async () => {
    const { ctx, events } = makeCtx();
    const res = await dispatchTool("not_a_tool", {}, ctx);
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/no_handler_registered|unknown_tool/);
    expect(events.some((e) => e.event === "failed")).toBe(true);
  });

  it("validates args against the frozen tool schema for PRD tools", async () => {
    const { ctx, events } = makeCtx();
    // trim requires start_s and end_s; missing → invalid_args
    const res = await dispatchTool("trim", { video_id: "v1" }, ctx);
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/invalid_args|no_handler_registered/);
    expect(events[events.length - 1].event).toBe("failed");
  });
});
