import { describe, expect, it } from "vitest";
import { LONG_JOB_EVENTS } from "@/lib/tools/types";
import { MOCK_STREAMS } from "./mock-events";

// FE/ORC contract: every mock event must use a declared LongJobEvent, carry
// tool_name + job_id, and end on a terminal event (completed | failed).

describe("mock streams", () => {
  for (const [name, stream] of Object.entries(MOCK_STREAMS)) {
    it(`${name} uses only declared events`, () => {
      for (const e of stream.events) {
        expect(LONG_JOB_EVENTS).toContain(e.event);
        expect(e.tool_name).toBe(stream.tool_name);
        expect(e.job_id).toBeTruthy();
      }
    });

    it(`${name} terminates on completed or failed`, () => {
      const last = stream.events[stream.events.length - 1];
      expect(["completed", "failed"]).toContain(last.event);
    });

    it(`${name} has monotonically non-decreasing delay_ms`, () => {
      let prev = -1;
      for (const e of stream.events) {
        expect(e.delay_ms).toBeGreaterThanOrEqual(prev);
        prev = e.delay_ms;
      }
    });
  }
});
