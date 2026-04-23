import { beforeEach, describe, expect, it } from "vitest";
import type {
  ChatCompletionChunk,
  ChatCompletionCreateParams,
} from "openai/resources/chat/completions";

import { runChatLoop } from "./loop";
import type { SSEEvent } from "./sse";
import {
  clearHandlers,
  registerHandler,
  setJobsRepo,
  type DispatchContext,
  type HandlerContext,
} from "@/lib/tools/dispatch";
import { InMemoryJobsRepo } from "@/lib/tools/jobs-repo";
import type { LongJobMessage } from "@/lib/tools/types";

type RecordedCall = {
  messages: ChatCompletionCreateParams["messages"];
  tools: ChatCompletionCreateParams["tools"];
  prompt_cache_key?: string;
};

function streamFromChunks(
  chunks: Array<Partial<ChatCompletionChunk> & { choices: ChatCompletionChunk["choices"] }>,
): AsyncIterable<ChatCompletionChunk> {
  // Mint a plausible ChatCompletionChunk so the loop's code path doesn't blow
  // up on missing top-level fields.
  const complete = chunks.map((c) => ({
    id: "chunk",
    created: 0,
    model: "mock",
    object: "chat.completion.chunk" as const,
    ...c,
  })) as ChatCompletionChunk[];
  return {
    async *[Symbol.asyncIterator]() {
      for (const c of complete) yield c;
    },
  };
}

function choice(
  delta: ChatCompletionChunk.Choice["delta"],
  finish_reason: ChatCompletionChunk.Choice["finish_reason"] = null,
): ChatCompletionChunk["choices"] {
  return [{ index: 0, delta, finish_reason, logprobs: null }];
}

function makeMockClient(scripts: Array<AsyncIterable<ChatCompletionChunk>>) {
  const calls: RecordedCall[] = [];
  let i = 0;
  const client = {
    chat: {
      completions: {
        create: async (
          params: ChatCompletionCreateParams & { prompt_cache_key?: string },
        ) => {
          calls.push({
            messages: params.messages,
            tools: params.tools,
            prompt_cache_key: params.prompt_cache_key,
          });
          const script = scripts[i++];
          if (!script) throw new Error(`mock ran out of scripts at turn ${i}`);
          return script;
        },
      },
    },
  } as unknown as Parameters<typeof runChatLoop>[0]["client"];
  return { client, calls };
}

function makeDispatchCtx() {
  const jobEvents: LongJobMessage[] = [];
  const ctx: DispatchContext = {
    project_id: "p1",
    request_id: "r1",
    onEvent: (ev) => jobEvents.push(ev),
  };
  return { ctx, jobEvents };
}

beforeEach(() => {
  setJobsRepo(new InMemoryJobsRepo());
  clearHandlers();
  registerHandler("hello", {
    class: "deterministic",
    run: async (args, ctx: HandlerContext) => {
      await ctx.emitStage("running");
      const echo = typeof args === "object" && args !== null ? args : { args };
      return { echo };
    },
  });
});

describe("runChatLoop", () => {
  it("streams content tokens, emits message + done when model finishes without tool calls", async () => {
    const { client } = makeMockClient([
      streamFromChunks([
        { choices: choice({ role: "assistant", content: "Hel" }) },
        { choices: choice({ content: "lo." }) },
        { choices: choice({}, "stop") },
      ]),
    ]);
    const sent: SSEEvent[] = [];
    const { ctx } = makeDispatchCtx();

    await runChatLoop({
      client,
      model: "mock",
      system: "sys",
      messages: [{ role: "user", content: "hi" }],
      tools: [],
      dispatchCtx: ctx,
      send: (ev) => sent.push(ev),
    });

    expect(sent.map((e) => e.type)).toEqual([
      "token",
      "token",
      "message",
      "done",
    ]);
    const message = sent.find((e) => e.type === "message");
    expect(message).toMatchObject({ content: "Hello." });
  });

  it("dispatches tool calls and loops until finish_reason=stop", async () => {
    const { client, calls } = makeMockClient([
      // Turn 1: request hello tool call in two delta fragments
      streamFromChunks([
        { choices: choice({ role: "assistant" }) },
        {
          choices: choice({
            tool_calls: [
              {
                index: 0,
                id: "call_1",
                type: "function",
                function: { name: "hello", arguments: '{"na' },
              },
            ],
          }),
        },
        {
          choices: choice({
            tool_calls: [
              {
                index: 0,
                function: { arguments: 'me":"caveman"}' },
              },
            ],
          }),
        },
        { choices: choice({}, "tool_calls") },
      ]),
      // Turn 2: model replies with a final message
      streamFromChunks([
        { choices: choice({ role: "assistant", content: "Done." }) },
        { choices: choice({}, "stop") },
      ]),
    ]);
    const sent: SSEEvent[] = [];
    const { ctx, jobEvents } = makeDispatchCtx();

    await runChatLoop({
      client,
      model: "mock",
      system: "sys",
      messages: [{ role: "user", content: "say hi" }],
      tools: [],
      dispatchCtx: ctx,
      send: (ev) => sent.push(ev),
      promptCacheKey: "cache-k",
    });

    const types = sent.map((e) => e.type);
    expect(types).toContain("tool_call");
    expect(types).toContain("tool_result");
    expect(types[types.length - 2]).toBe("message");
    expect(types[types.length - 1]).toBe("done");

    const toolCall = sent.find((e) => e.type === "tool_call");
    expect(toolCall).toMatchObject({
      name: "hello",
      args: { name: "caveman" },
    });
    const toolResult = sent.find((e) => e.type === "tool_result");
    expect(toolResult).toMatchObject({ name: "hello", ok: true });

    // Dispatch emitted started → stage → completed LongJobMessage events.
    expect(jobEvents.map((e) => e.event)).toEqual([
      "started",
      "stage",
      "completed",
    ]);

    // Turn 2 sees the tool output appended — this is the round-trip contract.
    expect(calls).toHaveLength(2);
    const turn2 = calls[1];
    const last = turn2.messages[turn2.messages.length - 1];
    expect(last.role).toBe("tool");
    expect("tool_call_id" in last && last.tool_call_id).toBe("call_1");
    expect(turn2.prompt_cache_key).toBe("cache-k");
  });

  it("stops at maxTurns and emits an error when the model never settles", async () => {
    // Two back-to-back tool-call turns; maxTurns=2 → exits before third.
    const toolTurn = () =>
      streamFromChunks([
        {
          choices: choice({
            role: "assistant",
            tool_calls: [
              {
                index: 0,
                id: `call_${Math.random()}`,
                type: "function",
                function: { name: "hello", arguments: "{}" },
              },
            ],
          }),
        },
        { choices: choice({}, "tool_calls") },
      ]);
    const { client } = makeMockClient([toolTurn(), toolTurn()]);
    const sent: SSEEvent[] = [];
    const { ctx } = makeDispatchCtx();

    await runChatLoop({
      client,
      model: "mock",
      system: "sys",
      messages: [{ role: "user", content: "loop" }],
      tools: [],
      dispatchCtx: ctx,
      send: (ev) => sent.push(ev),
      maxTurns: 2,
    });

    const err = sent.find((e) => e.type === "error");
    expect(err).toBeDefined();
    expect("message" in (err as object) && (err as { message: string }).message).toMatch(
      /max_turns_exceeded/,
    );
    expect(sent[sent.length - 1].type).toBe("done");
  });
});
