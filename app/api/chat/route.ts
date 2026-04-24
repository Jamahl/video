import { NextResponse, type NextRequest } from "next/server";
import type { ChatCompletionMessageParam } from "openai/resources/chat/completions";

import { openai } from "@/lib/clients/openai";
import { chatRequestSchema, type ChatMessage } from "@/lib/chat/request";
import { createSSEStream, SSE_HEADERS, type SSEEvent } from "@/lib/chat/sse";
import { runChatLoop } from "@/lib/chat/loop";
import { toOpenAIToolSchemas } from "@/lib/tools/schemas";
import { systemPrompt } from "@/prompts/system";
import type { DispatchContext } from "@/lib/tools/dispatch";
import "@/lib/tools/handlers"; // side-effect: registerDefaultHandlers()
import { withRequestId } from "@/lib/log";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const DEFAULT_MODEL = process.env.OPENAI_CHAT_MODEL ?? "gpt-5.4-2026-03-05";

// Stub context used when no video is loaded yet. Swapped out for a real
// DB/Supabase lookup by DB-4 / FE once the video repo lands.
function stubVideoContext(videoId?: string) {
  return {
    video_url: videoId ? `supabase://videos/${videoId}.mp4` : "(no video)",
    duration_s: 0,
    aspect_ratio: "9:16",
    n_shots: 1,
    describe_video_output: "(no description yet)",
    n_versions: 0,
  };
}

function toOpenAIMessages(
  msgs: ChatMessage[],
  attachments: { url: string }[] | undefined,
): ChatCompletionMessageParam[] {
  // If the last message is from the user and there are image attachments, fold
  // them into the user's content parts so the vision-capable model sees them.
  const out: ChatCompletionMessageParam[] = msgs.map(
    (m) => m as ChatCompletionMessageParam,
  );
  if (!attachments || attachments.length === 0) return out;

  for (let i = out.length - 1; i >= 0; i--) {
    const m = out[i];
    if (m.role !== "user") continue;
    const existingParts =
      typeof m.content === "string"
        ? [{ type: "text" as const, text: m.content }]
        : Array.isArray(m.content)
          ? m.content
          : [];
    out[i] = {
      role: "user",
      content: [
        ...existingParts,
        ...attachments.map((a) => ({
          type: "image_url" as const,
          image_url: { url: a.url },
        })),
      ],
    };
    break;
  }
  return out;
}

export async function POST(req: NextRequest): Promise<Response> {
  const requestId = crypto.randomUUID();
  const log = withRequestId(requestId);

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { error: "invalid_json" },
      { status: 400, headers: { "x-request-id": requestId } },
    );
  }

  const parsed = chatRequestSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: "invalid_request",
        issues: parsed.error.issues.map((i) => ({
          path: i.path.join("."),
          message: i.message,
        })),
      },
      { status: 400, headers: { "x-request-id": requestId } },
    );
  }

  const { project_id, video_id: rawVideoId, messages, attachments } = parsed.data;
  let video_id = rawVideoId;
  if (!video_id) {
    try {
      const { listByProject } = await import("@/lib/repo/videos");
      const vids = await listByProject(project_id);
      video_id = vids[0]?.id;
    } catch {
      // fall through — system prompt will show "(no video)"
    }
  }
  log.info({ project_id, video_id, messages: messages.length }, "chat request");

  const sse = createSSEStream();
  // Abort the loop if the client disconnects.
  req.signal.addEventListener("abort", () => sse.close());

  const dispatchCtx: DispatchContext = {
    project_id,
    video_id,
    request_id: requestId,
    onEvent: (ev) => sse.send({ type: "job", payload: ev }),
    signal: req.signal,
  };

  const system = systemPrompt(stubVideoContext(video_id));
  const openAIMessages = toOpenAIMessages(messages, attachments);

  (async () => {
    try {
      await runChatLoop({
        client: openai(),
        model: DEFAULT_MODEL,
        system,
        messages: openAIMessages,
        tools: toOpenAIToolSchemas() as Parameters<
          typeof runChatLoop
        >[0]["tools"],
        dispatchCtx,
        send: (ev: SSEEvent) => sse.send(ev),
        promptCacheKey: `videocursor:${project_id}`,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      log.error({ err: message }, "chat loop failed");
      sse.send({ type: "error", message });
      sse.send({ type: "done" });
    } finally {
      sse.close();
    }
  })();

  return new Response(sse.stream, {
    headers: { ...SSE_HEADERS, "x-request-id": requestId },
  });
}
