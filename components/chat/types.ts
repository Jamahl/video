import type { LongJobMessage } from "@/lib/tools/types";

export type JobThread = {
  jobId: string;
  toolName: string;
  events: LongJobMessage[];
  status: "running" | "completed" | "failed";
};

export type ChatTurn =
  | { id: string; role: "user"; text: string }
  | {
      id: string;
      role: "assistant";
      text: string;
      jobs: JobThread[];
      pending: boolean;
      error?: string;
    };

export type AssistantTurn = Extract<ChatTurn, { role: "assistant" }>;

export type ChatState = {
  turns: ChatTurn[];
};

export type ChatAction =
  | { type: "submit_user"; id: string; text: string }
  | { type: "start_assistant"; id: string }
  | { type: "token"; turnId: string; delta: string }
  | { type: "job_event"; turnId: string; event: LongJobMessage }
  | { type: "realtime_job_event"; event: LongJobMessage }
  | { type: "final_message"; turnId: string; content: string }
  | { type: "end_turn"; turnId: string }
  | { type: "error"; turnId: string; message: string }
  | { type: "reset" }
  | { type: "hydrate"; state: ChatState };
