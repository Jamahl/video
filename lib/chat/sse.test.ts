import { describe, expect, it } from "vitest";
import { createSSEStream, formatSSE, SSE_HEADERS } from "./sse";

describe("formatSSE", () => {
  it("emits event + data framing per W3C SSE", () => {
    const wire = formatSSE({ type: "token", delta: "hi" });
    expect(wire).toBe(`event: token\ndata: ${JSON.stringify({ delta: "hi" })}\n\n`);
  });

  it("serializes object payloads", () => {
    const wire = formatSSE({
      type: "tool_call",
      id: "c1",
      name: "hello",
      args: { x: 1 },
    });
    expect(wire).toContain("event: tool_call");
    expect(wire).toContain('"id":"c1"');
    expect(wire).toContain('"name":"hello"');
    expect(wire).toContain('"args":{"x":1}');
  });

  it("tool_result preserves ok / job_id / error", () => {
    const wire = formatSSE({
      type: "tool_result",
      id: "c1",
      name: "hello",
      ok: false,
      error: "boom",
      job_id: "j1",
    });
    const [, data] = wire.split("data: ");
    const payload = JSON.parse(data.trim());
    expect(payload).toEqual({
      id: "c1",
      name: "hello",
      ok: false,
      error: "boom",
      job_id: "j1",
    });
  });
});

describe("SSE_HEADERS", () => {
  it("declares text/event-stream and disables buffering", () => {
    expect(SSE_HEADERS["Content-Type"]).toMatch(/text\/event-stream/);
    expect(SSE_HEADERS["Cache-Control"]).toMatch(/no-cache/);
    expect(SSE_HEADERS["X-Accel-Buffering"]).toBe("no");
  });
});

describe("createSSEStream", () => {
  it("pushes events to the readable side in order and closes cleanly", async () => {
    const { stream, send, close } = createSSEStream();
    send({ type: "token", delta: "a" });
    send({ type: "token", delta: "b" });
    send({ type: "done" });
    close();

    const reader = stream.getReader();
    const decoder = new TextDecoder();
    let out = "";
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      out += decoder.decode(value);
    }
    expect(out).toContain("event: token");
    expect(out).toContain('"delta":"a"');
    expect(out).toContain('"delta":"b"');
    expect(out).toContain("event: done");
  });

  it("send after close is a no-op", () => {
    const { send, close } = createSSEStream();
    close();
    // Must not throw when the stream is already closed.
    expect(() => send({ type: "token", delta: "x" })).not.toThrow();
  });
});
