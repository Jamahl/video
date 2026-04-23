import type {
  AssistantTurn,
  ChatAction,
  ChatState,
  ChatTurn,
} from "./types";

export const initialState: ChatState = { turns: [] };

export function chatReducer(state: ChatState, action: ChatAction): ChatState {
  switch (action.type) {
    case "reset":
      return initialState;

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
      return mapAssistant(state, action.turnId, (t) => {
        const ev = action.event;
        const jobs = t.jobs.slice();
        const idx = jobs.findIndex((j) => j.jobId === ev.job_id);
        const existing =
          idx >= 0
            ? jobs[idx]
            : {
                jobId: ev.job_id,
                toolName: ev.tool_name,
                events: [],
                status: "running" as const,
              };
        const next = {
          ...existing,
          events: [...existing.events, ev],
          status:
            ev.event === "completed"
              ? ("completed" as const)
              : ev.event === "failed"
                ? ("failed" as const)
                : existing.status,
        };
        if (idx >= 0) jobs[idx] = next;
        else jobs.push(next);
        return { ...t, jobs };
      });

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
