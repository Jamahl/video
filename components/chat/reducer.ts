import type { LongJobMessage } from "@/lib/tools/types";
import type {
  AssistantTurn,
  ChatAction,
  ChatState,
  ChatTurn,
  JobThread,
} from "./types";

export const initialState: ChatState = { turns: [] };

export function chatReducer(state: ChatState, action: ChatAction): ChatState {
  switch (action.type) {
    case "reset":
      return initialState;

    case "hydrate":
      return action.state;

    case "submit_user":
      return {
        turns: [
          ...state.turns,
          { id: action.id, role: "user", text: action.text },
        ],
      };

    case "start_assistant":
      return {
        turns: [
          ...state.turns,
          {
            id: action.id,
            role: "assistant",
            text: "",
            jobs: [],
            pending: true,
          },
        ],
      };

    case "token":
      return mapAssistant(state, action.turnId, (t) => ({
        ...t,
        text: t.text + action.delta,
      }));

    case "job_event":
      return mapAssistant(state, action.turnId, (t) =>
        applyJobEvent(t, action.event, { allowNewThread: true }),
      );

    case "realtime_job_event": {
      // Realtime broadcasts arrive without a turnId; route by job_id to the
      // assistant turn that already owns this job. Drop if no thread exists
      // yet — the dispatcher always emits "started" via SSE first.
      const ev = action.event;
      let matched = false;
      const turns = state.turns.map((t) => {
        if (t.role !== "assistant") return t;
        if (!t.jobs.some((j) => j.jobId === ev.job_id)) return t;
        matched = true;
        return applyJobEvent(t, ev, { allowNewThread: false });
      });
      return matched ? { ...state, turns } : state;
    }

    case "final_message":
      return mapAssistant(state, action.turnId, (t) => ({
        ...t,
        text: action.content || t.text,
      }));

    case "end_turn":
      return mapAssistant(state, action.turnId, (t) => ({
        ...t,
        pending: false,
      }));

    case "error":
      return mapAssistant(state, action.turnId, (t) => ({
        ...t,
        pending: false,
        error: action.message,
      }));
  }
}

function mapAssistant(
  state: ChatState,
  turnId: string,
  fn: (t: AssistantTurn) => ChatTurn,
): ChatState {
  return {
    turns: state.turns.map((t) =>
      t.id === turnId && t.role === "assistant" ? fn(t) : t,
    ),
  };
}

function applyJobEvent(
  turn: AssistantTurn,
  ev: LongJobMessage,
  opts: { allowNewThread: boolean },
): ChatTurn {
  const jobs = turn.jobs.slice();
  const idx = jobs.findIndex((j) => j.jobId === ev.job_id);
  if (idx < 0 && !opts.allowNewThread) return turn;
  const existing: JobThread =
    idx >= 0
      ? jobs[idx]
      : {
          jobId: ev.job_id,
          toolName: ev.tool_name,
          events: [],
          status: "running",
        };
  // Dedupe: SSE relays + Realtime broadcasts can both deliver the same event;
  // drop if it matches the most recent one for this job by content.
  const last = existing.events[existing.events.length - 1];
  if (last && eventFingerprint(last) === eventFingerprint(ev)) {
    return turn;
  }
  const next: JobThread = {
    ...existing,
    events: [...existing.events, ev],
    status:
      ev.event === "completed"
        ? "completed"
        : ev.event === "failed"
          ? "failed"
          : existing.status,
  };
  if (idx >= 0) jobs[idx] = next;
  else jobs.push(next);
  return { ...turn, jobs };
}

function eventFingerprint(e: LongJobMessage): string {
  return `${e.event}|${e.stage ?? ""}|${e.pct ?? ""}|${e.message ?? ""}`;
}
