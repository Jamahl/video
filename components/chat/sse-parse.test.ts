import { describe, expect, it } from "vitest";
import { parseSSE } from "./sse-parse";

function toStream(chunks: string[]): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(c) {
      for (const ch of chunks) c.enqueue(enc.encode(ch));
      c.close();
    },
  });
}

async function collect<T>(it: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const x of it) out.push(x);
  return out;
}

describe("parseSSE", () => {
  it("parses well-formed events", async () => {
    const stream = toStream([
      'event: token\ndata: {"delta":"hi"}\n\n',
      'event: done\ndata: {}\n\n',
    ]);
    const events = await collect(parseSSE(stream));
    expect(events).toEqual([
      { type: "token", delta: "hi" },
      { type: "done" },
    ]);
  });

  it("re-assembles events split across chunks", async () => {
    const stream = toStream([
      "event: token\nda",
      'ta: {"delta":"hello"}\n\nevent: done\ndata: {}\n\n',
    ]);
    const events = await collect(parseSSE(stream));
    expect(events[0]).toEqual({ type: "token", delta: "hello" });
    expect(events[1]).toEqual({ type: "done" });
  });

  it("ignores chunks with no event field", async () => {
    const stream = toStream(['data: {"x":1}\n\n']);
    const events = await collect(parseSSE(stream));
    expect(events).toHaveLength(0);
  });
});
