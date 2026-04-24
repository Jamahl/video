// OpenAI tool-use loop.
//
// One iteration:
//   1. Stream chat.completions.create with tools=toOpenAIToolSchemas().
//   2. As content deltas arrive, emit {type: "token"}.
//   3. Accumulate tool_calls as they stream in.
//   4. When the stream ends with finish_reason=tool_calls, dispatch every
//      tool call via lib/tools/dispatch, append a role="tool" message with the
//      result, emit {type: "tool_call"} + {type: "tool_result"} per call,
//      and loop.
//   5. When finish_reason=stop, emit {type: "message"} with the final text
//      and {type: "done"}.
//
// Loop guard: hard cap at MAX_TURNS to prevent runaway tool spirals.

import type OpenAI from "openai";
import type {
  ChatCompletionChunk,
  ChatCompletionMessageParam,
  ChatCompletionTool,
} from "openai/resources/chat/completions";

import { dispatchTool, type DispatchContext } from "@/lib/tools/dispatch";
import type { SSEEvent } from "@/lib/chat/sse";

export type RunLoopArgs = {
  client: Pick<OpenAI, "chat">;
  model: string;
  system: string;
  messages: ChatCompletionMessageParam[];
  tools: ChatCompletionTool[];
  dispatchCtx: DispatchContext;
  send: (ev: SSEEvent) => void;
  maxTurns?: number;
  /** When set, appended to chat.completions.create as prompt_cache_key. */
  promptCacheKey?: string;
};

type PendingCall = {
  id: string;
  name: string;
  arguments: string; // accumulated JSON string
};

const DEFAULT_MAX_TURNS = 6;

export async function runChatLoop(args: RunLoopArgs): Promise<void> {
  const {
    client,
    model,
    system,
    messages,
    tools,
    dispatchCtx,
    send,
    maxTurns = DEFAULT_MAX_TURNS,
    promptCacheKey,
  } = args;

  const history: ChatCompletionMessageParam[] = [
    { role: "system", content: system },
    ...messages,
  ];

  for (let turn = 0; turn < maxTurns; turn++) {
    const stream = await client.chat.completions.create({
      model,
      messages: history,
      tools,
      tool_choice: "auto",
      stream: true,
      ...(promptCacheKey ? { prompt_cache_key: promptCacheKey } : {}),
    });

    const pendingById = new Map<string, PendingCall>();
    const pendingByIndex = new Map<number, string>();
    let assistantContent = "";
    let finishReason: ChatCompletionChunk.Choice["finish_reason"] = null;

    for await (const chunk of stream) {
      if (dispatchCtx.signal?.aborted) return;
      const choice = chunk.choices[0];
      if (!choice) continue;

      const delta = choice.delta;
      if (delta?.content) {
        assistantContent += delta.content;
        send({ type: "token", delta: delta.content });
      }

      if (delta?.tool_calls) {
        for (const tc of delta.tool_calls) {
          const key = tc.id ?? pendingByIndex.get(tc.index) ?? `idx:${tc.index}`;
          if (tc.id) pendingByIndex.set(tc.index, tc.id);
          const existing =
            pendingById.get(key) ??
            ({
              id: tc.id ?? key,
              name: tc.function?.name ?? "",
              arguments: "",
            } satisfies PendingCall);
          if (tc.function?.name) existing.name = tc.function.name;
          if (tc.function?.arguments) existing.arguments += tc.function.arguments;
          pendingById.set(key, existing);
        }
      }

      if (choice.finish_reason) finishReason = choice.finish_reason;
    }

    if (finishReason === "tool_calls" && pendingById.size > 0) {
      const calls = Array.from(pendingById.values()).filter((c) => c.id);
      // Record the assistant turn (with tool_calls) so the model sees its own plan.
      history.push({
        role: "assistant",
        content: assistantContent || null,
        tool_calls: calls.map((c) => ({
          id: c.id,
          type: "function" as const,
          function: { name: c.name, arguments: c.arguments || "{}" },
        })),
      });

      for (const call of calls) {
        let parsedArgs: Record<string, unknown>;
        try {
          parsedArgs = call.arguments ? JSON.parse(call.arguments) : {};
        } catch {
          parsedArgs = { __raw: call.arguments };
        }
        if (
          dispatchCtx.video_id &&
          (typeof parsedArgs.video_id !== "string" ||
            !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
              parsedArgs.video_id,
            ))
        ) {
          parsedArgs.video_id = dispatchCtx.video_id;
        }
        send({
          type: "tool_call",
          id: call.id,
          name: call.name,
          args: parsedArgs,
        });
        const result = await dispatchTool(call.name, parsedArgs, dispatchCtx);
        send({
          type: "tool_result",
          id: call.id,
          name: call.name,
          ok: result.ok,
          result: result.result,
          error: result.error,
          job_id: result.job_id,
        });
        history.push({
          role: "tool",
          tool_call_id: call.id,
          content: JSON.stringify({
            ok: result.ok,
            job_id: result.job_id,
            ...(result.ok ? { result: result.result } : { error: result.error }),
          }),
        });
      }
      continue;
    }

    // finish_reason === "stop" (or anything else terminal): emit the final text.
    send({ type: "message", content: assistantContent });
    send({ type: "done" });
    return;
  }

  // Hit the turn cap — surface as an error so the client can react.
  send({
    type: "error",
    message: `max_turns_exceeded:${maxTurns}`,
  });
  send({ type: "done" });
}
