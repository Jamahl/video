import { describe, expect, it } from "vitest";
import { chatReducer, initialState } from "./reducer";
import { MOCK_EDIT_REGION_RECOLOR } from "@/lib/fixtures/mock-events";
import type { ChatState } from "./types";

describe("chatReducer", () => {
  it("submit_user appends a user turn", () => {
    const s = chatReducer(initialState, {
      type: "submit_user",
      id: "u1",
      text: "hi",
    });
    expect(s.turns).toHaveLength(1);
    expect(s.turns[0]).toMatchObject({ id: "u1", role: "user", text: "hi" });
  });

  it("start_assistant + token aggregates streamed text", () => {
    let s: ChatState = chatReducer(initialState, {
      type: "submit_user",
      id: "u1",
      text: "hi",
    });
    s = chatReducer(s, { type: "start_assistant", id: "a1" });
    s = chatReducer(s, { type: "token", turnId: "a1", delta: "He" });
    s = chatReducer(s, { type: "token", turnId: "a1", delta: "llo" });
    const a = s.turns[1];
    expect(a.role).toBe("assistant");
    if (a.role === "assistant") {
      expect(a.text).toBe("Hello");
      expect(a.pending).toBe(true);
    }
  });

  it("job_event groups events by job_id and tracks status", () => {
    let s: ChatState = chatReducer(initialState, {
      type: "start_assistant",
      id: "a1",
    });
    for (const ev of MOCK_EDIT_REGION_RECOLOR.events) {
      s = chatReducer(s, { type: "job_event", turnId: "a1", event: ev });
    }
    const a = s.turns[0];
    expect(a.role).toBe("assistant");
    if (a.role === "assistant") {
      expect(a.jobs).toHaveLength(1);
      const job = a.jobs[0];
      expect(job.toolName).toBe("edit_region");
      expect(job.events).toHaveLength(MOCK_EDIT_REGION_RECOLOR.events.length);
      expect(job.status).toBe("completed");
    }
  });

  it("end_turn flips pending false; error sets error + pending false", () => {
    let s: ChatState = chatReducer(initialState, {
      type: "start_assistant",
      id: "a1",
    });
    s = chatReducer(s, { type: "end_turn", turnId: "a1" });
    const ended = s.turns[0];
    if (ended.role === "assistant") expect(ended.pending).toBe(false);

    let s2: ChatState = chatReducer(initialState, {
      type: "start_assistant",
      id: "a2",
    });
    s2 = chatReducer(s2, {
      type: "error",
      turnId: "a2",
      message: "boom",
    });
    const errored = s2.turns[0];
    if (errored.role === "assistant") {
      expect(errored.pending).toBe(false);
      expect(errored.error).toBe("boom");
    }
  });

  it("reset clears state", () => {
    let s: ChatState = chatReducer(initialState, {
      type: "submit_user",
      id: "u1",
      text: "hi",
    });
    s = chatReducer(s, { type: "reset" });
    expect(s.turns).toHaveLength(0);
  });

  it("dedupes consecutive identical job events from any source", () => {
    let s: ChatState = chatReducer(initialState, {
      type: "start_assistant",
      id: "a1",
    });
    const ev = MOCK_EDIT_REGION_RECOLOR.events[1]; // a "stage" event
    s = chatReducer(s, { type: "job_event", turnId: "a1", event: ev });
    s = chatReducer(s, { type: "realtime_job_event", event: ev });
    s = chatReducer(s, { type: "job_event", turnId: "a1", event: ev });
    const a = s.turns[0];
    if (a.role === "assistant") {
      expect(a.jobs[0].events).toHaveLength(1);
    }
  });

  it("realtime_job_event routes by job_id and updates the right turn", () => {
    const start = MOCK_EDIT_REGION_RECOLOR.events[0];
    const stage = MOCK_EDIT_REGION_RECOLOR.events[1];
    const completed =
      MOCK_EDIT_REGION_RECOLOR.events[
        MOCK_EDIT_REGION_RECOLOR.events.length - 1
      ];

    let s: ChatState = chatReducer(initialState, {
      type: "start_assistant",
      id: "a1",
    });
    // SSE seeds the thread with "started"
    s = chatReducer(s, { type: "job_event", turnId: "a1", event: start });
    // Realtime adds two more events
    s = chatReducer(s, { type: "realtime_job_event", event: stage });
    s = chatReducer(s, { type: "realtime_job_event", event: completed });
    const a = s.turns[0];
    if (a.role === "assistant") {
      expect(a.jobs[0].events).toHaveLength(3);
      expect(a.jobs[0].status).toBe("completed");
    }
  });

  it("realtime_job_event is a no-op when no thread exists for job_id", () => {
    let s: ChatState = chatReducer(initialState, {
      type: "start_assistant",
      id: "a1",
    });
    const stage = MOCK_EDIT_REGION_RECOLOR.events[1];
    s = chatReducer(s, { type: "realtime_job_event", event: stage });
    const a = s.turns[0];
    if (a.role === "assistant") {
      expect(a.jobs).toHaveLength(0);
    }
  });
});
