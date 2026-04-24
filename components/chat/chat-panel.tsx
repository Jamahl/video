"use client";

import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Radio, Send, Sparkles } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  MOCK_EDIT_REGION_RECOLOR,
  replayMockStream,
} from "@/lib/fixtures/mock-events";
import { cn } from "@/lib/utils";
import type { ChatMessage } from "@/lib/chat/request";

import { useCurrentVideoId } from "@/components/current-video-store";
import { subscribeChatSend } from "./bus";
import { JobProgress } from "./job-progress";
import { chatReducer, initialState } from "./reducer";
import { parseSSE } from "./sse-parse";
import type { ChatState, ChatTurn } from "./types";
import { useJobRealtime } from "./use-job-realtime";

const STUB_PROJECT_ID = "00000000-0000-0000-0000-000000000001";

// FE-9 dev smoke: only rendered when running on localhost so we don't ship
// the broadcast trigger to anything that looks like a real environment.
const CHAT_STORAGE_KEY = "videocursor.chat.v1";

export function ChatPanel({ projectId = STUB_PROJECT_ID }: { projectId?: string } = {}) {
  const [state, dispatch] = useReducer(chatReducer, initialState);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [isLocalhost, setIsLocalhost] = useState(false);
  const hydratedRef = useRef(false);
  useEffect(() => {
    setIsLocalhost(/^(localhost|127\.0\.0\.1|0\.0\.0\.0)$/.test(window.location.hostname));
    try {
      const raw = window.localStorage.getItem(CHAT_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as typeof state;
        if (parsed?.turns?.length) {
          dispatch({ type: "hydrate", state: parsed });
        }
      }
    } catch {
      // stale storage — ignore
    }
    hydratedRef.current = true;
  }, []);
  useEffect(() => {
    if (!hydratedRef.current) return;
    try {
      window.localStorage.setItem(CHAT_STORAGE_KEY, JSON.stringify(state));
    } catch {
      // quota or disabled — ignore
    }
  }, [state]);
  const abortRef = useRef<AbortController | null>(null);
  const scrollerRef = useScrollPin(state.turns);

  const router = useRouter();
  void router;
  const currentVideoId = useCurrentVideoId();
  const activeJobIds = collectActiveJobIds(state);
  useJobRealtime({
    activeJobIds,
    onEvent: (msg) => {
      dispatch({ type: "realtime_job_event", event: msg });
      if (msg.event === "completed") {
        // Hard reload — router.refresh() sometimes leaves the grid layout
        // in a half-hydrated state while the version tree expands.
        setTimeout(() => window.location.reload(), 500);
      }
    },
  });

  const sendRef = useRef<((text: string) => Promise<void>) | null>(null);
  useEffect(() => {
    return subscribeChatSend((text) => {
      void sendRef.current?.(text);
    });
  }, []);

  const send = useCallback(
    async (text: string) => {
      const trimmed = text.trim();
      if (!trimmed || sending) return;
      setSending(true);
      setInput("");

      const userId = crypto.randomUUID();
      const assistantId = crypto.randomUUID();
      dispatch({ type: "submit_user", id: userId, text: trimmed });
      dispatch({ type: "start_assistant", id: assistantId });

      const ctl = new AbortController();
      abortRef.current = ctl;

      const wireMessages: ChatMessage[] = [
        { role: "user", content: trimmed },
      ];
      try {
        const res = await fetch("/api/chat", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            project_id: projectId,
            video_id: currentVideoId ?? undefined,
            messages: wireMessages,
          }),
          signal: ctl.signal,
        });
        if (!res.ok || !res.body) {
          const detail = await safeText(res);
          dispatch({
            type: "error",
            turnId: assistantId,
            message: `chat ${res.status}${detail ? `: ${detail}` : ""}`,
          });
          return;
        }
        for await (const ev of parseSSE(res.body, ctl.signal)) {
          switch (ev.type) {
            case "token":
              dispatch({
                type: "token",
                turnId: assistantId,
                delta: ev.delta,
              });
              break;
            case "job":
              dispatch({
                type: "job_event",
                turnId: assistantId,
                event: ev.payload,
              });
              break;
            case "message":
              dispatch({
                type: "final_message",
                turnId: assistantId,
                content: ev.content,
              });
              break;
            case "error":
              dispatch({
                type: "error",
                turnId: assistantId,
                message: ev.message,
              });
              break;
            case "done":
              dispatch({ type: "end_turn", turnId: assistantId });
              break;
          }
        }
        dispatch({ type: "end_turn", turnId: assistantId });
      } catch (err) {
        if ((err as Error).name === "AbortError") return;
        dispatch({
          type: "error",
          turnId: assistantId,
          message: (err as Error).message,
        });
      } finally {
        setSending(false);
        abortRef.current = null;
      }
    },
    [sending],
  );

  // Bind latest send into the ref so the window-event bus always invokes
  // the freshest closure without re-subscribing every render.
  useEffect(() => {
    sendRef.current = send;
  }, [send]);

  const smokeRealtime = useCallback(async () => {
    if (sending) return;
    const userId = crypto.randomUUID();
    const assistantId = crypto.randomUUID();
    const jobId = `smoke-${crypto.randomUUID()}`;
    dispatch({
      type: "submit_user",
      id: userId,
      text: "[smoke] kick a synthetic Realtime broadcast",
    });
    dispatch({ type: "start_assistant", id: assistantId });
    // Seed the JobThread via SSE-style action so the Realtime hook will
    // attach to this jobId. Subsequent stage events arrive via Realtime.
    dispatch({
      type: "job_event",
      turnId: assistantId,
      event: {
        job_id: jobId,
        tool_name: "edit_region",
        event: "started",
        message: "Listening on jobChannel — broadcasting from server…",
        ts: new Date().toISOString(),
      },
    });
    setSending(true);
    try {
      const res = await fetch("/api/dev/broadcast", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          job_id: jobId,
          tool_name: "edit_region",
          count: 5,
          interval_ms: 600,
        }),
      });
      if (!res.ok) {
        dispatch({
          type: "error",
          turnId: assistantId,
          message: `broadcast ${res.status}`,
        });
        return;
      }
      dispatch({
        type: "final_message",
        turnId: assistantId,
        content:
          "Broadcast sent. Stages above arrived via Supabase Realtime.",
      });
    } finally {
      // Don't end_turn yet — let the realtime "completed" event flip status.
      // After ~5s nothing more will arrive; flip to allow new sends.
      setTimeout(() => {
        dispatch({ type: "end_turn", turnId: assistantId });
        setSending(false);
      }, 4_500);
    }
  }, [sending]);

  const replayMock = useCallback(async () => {
    if (sending) return;
    const userId = crypto.randomUUID();
    const assistantId = crypto.randomUUID();
    dispatch({
      type: "submit_user",
      id: userId,
      text: "[demo] recolor jacket green",
    });
    dispatch({ type: "start_assistant", id: assistantId });
    setSending(true);
    try {
      for await (const ev of replayMockStream(MOCK_EDIT_REGION_RECOLOR, {
        speed: 12,
      })) {
        dispatch({ type: "job_event", turnId: assistantId, event: ev });
      }
      dispatch({
        type: "final_message",
        turnId: assistantId,
        content:
          "Recolor finished — verify_score 4.4. Ready as the next version.",
      });
    } finally {
      dispatch({ type: "end_turn", turnId: assistantId });
      setSending(false);
    }
  }, [sending]);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center justify-between border-b border-border px-4 py-3 text-xs font-medium uppercase tracking-wide text-muted-foreground">
        <span>Chat</span>
        <div className="flex items-center gap-1">
          {isLocalhost ? (
            <Button
              variant="ghost"
              size="xs"
              onClick={smokeRealtime}
              disabled={sending}
              title="Open jobChannel and push 5 events from /api/_dev/broadcast"
            >
              <Radio data-icon="inline-start" />
              Smoke Realtime
            </Button>
          ) : null}
          <Button
            variant="ghost"
            size="xs"
            onClick={replayMock}
            disabled={sending}
          >
            <Sparkles data-icon="inline-start" />
            Replay mock recolor
          </Button>
        </div>
      </div>

      <div
        ref={scrollerRef}
        className="min-h-0 flex-1 overflow-y-auto px-4 py-4"
        data-region="chat-messages"
      >
        {state.turns.length === 0 ? (
          <EmptyHint />
        ) : (
          <ol className="space-y-4">
            {state.turns.map((t) => (
              <li key={t.id}>
                <Turn turn={t} />
              </li>
            ))}
          </ol>
        )}
      </div>

      <form
        className="flex items-center gap-2 border-t border-border px-3 py-3"
        onSubmit={(e) => {
          e.preventDefault();
          void send(input);
        }}
      >
        <input
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Type a message or drop a reference image…"
          aria-label="Message"
          className="flex-1 rounded-md border border-input bg-background px-3 py-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
          disabled={sending}
        />
        <Button
          type="submit"
          variant="default"
          size="sm"
          disabled={sending || !input.trim()}
          aria-label="Send"
        >
          <Send data-icon="inline-start" />
          Send
        </Button>
      </form>
    </div>
  );
}

function Turn({ turn }: { turn: ChatTurn }) {
  if (turn.role === "user") {
    return (
      <div
        className="ml-auto max-w-[85%] rounded-md bg-primary px-3 py-2 text-sm text-primary-foreground w-fit"
        data-role="user"
      >
        {turn.text}
      </div>
    );
  }
  return (
    <div className="max-w-[95%] text-sm" data-role="assistant">
      {turn.text ? (
        <p className="whitespace-pre-wrap text-foreground">{turn.text}</p>
      ) : turn.pending && turn.jobs.length === 0 ? (
        <p className="text-muted-foreground italic">Thinking…</p>
      ) : null}
      {turn.jobs.map((j) => (
        <JobProgress key={j.jobId} job={j} />
      ))}
      {turn.error ? (
        <p
          className={cn(
            "mt-2 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive",
          )}
        >
          {turn.error}
        </p>
      ) : null}
    </div>
  );
}

function EmptyHint() {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-1 text-xs text-muted-foreground">
      <p>Start a chat or replay a mock stream to see progress lines.</p>
      <p className="opacity-70">
        Try “recolor the jacket green” or click <em>Replay mock recolor</em>.
      </p>
    </div>
  );
}

function useScrollPin<T>(dep: T) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [dep]);
  return ref;
}

async function safeText(res: Response): Promise<string> {
  try {
    return await res.text();
  } catch {
    return "";
  }
}

function collectActiveJobIds(state: ChatState): string[] {
  const ids: string[] = [];
  for (const t of state.turns) {
    if (t.role !== "assistant") continue;
    for (const j of t.jobs) {
      if (j.status === "running") ids.push(j.jobId);
    }
  }
  return ids;
}
