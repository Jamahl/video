import type { SSEEvent } from "@/lib/chat/sse";

export async function* parseSSE(
  body: ReadableStream<Uint8Array>,
  signal?: AbortSignal,
): AsyncGenerator<SSEEvent> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  try {
    while (true) {
      if (signal?.aborted) break;
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let idx: number;
      while ((idx = buf.indexOf("\n\n")) !== -1) {
        const chunk = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        const ev = parseChunk(chunk);
        if (ev) yield ev;
      }
    }
    const tail = buf.trim();
    if (tail) {
      const ev = parseChunk(tail);
      if (ev) yield ev;
    }
  } finally {
    reader.releaseLock();
  }
}

function parseChunk(chunk: string): SSEEvent | null {
  let event = "";
  let data = "";
  for (const line of chunk.split("\n")) {
    if (line.startsWith("event:")) event = line.slice(6).trim();
    else if (line.startsWith("data:")) data += line.slice(5).trim();
  }
  if (!event) return null;
  let payload: Record<string, unknown> = {};
  if (data) {
    try {
      payload = JSON.parse(data) as Record<string, unknown>;
    } catch {
      return null;
    }
  }
  return { type: event, ...payload } as unknown as SSEEvent;
}
