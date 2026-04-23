// Shared contract: long-job streaming event shape.
// Frozen at SETUP-3 — any change must be called out explicitly in an agent handoff.
// Source: PRD §E.4.

export const LONG_JOB_EVENTS = [
  "started",
  "stage",
  "progress",
  "completed",
  "failed",
  "retrying",
] as const;
export type LongJobEvent = (typeof LONG_JOB_EVENTS)[number];

export type LongJobMessage = {
  job_id: string;
  tool_name: string;
  event: LongJobEvent;
  stage?: string;
  pct?: number;
  message?: string;
  payload?: Record<string, unknown>;
  ts?: string; // ISO 8601 — optional, set by the dispatcher when missing
};

// jobs.status canonical values. `status` tracks the lifecycle of a job row.
// Per-stage detail lives in `stage_logs_json` as an array of LongJobMessage.
// Expanded from PRD §7 to include every stage any tool actually emits.
export const JOB_STATUS = [
  "queued",
  "running",
  "masking",
  "scene_graph",
  "training_lora",
  "keyframe",
  "propagating",
  "verifying",
  "retrying",
  "compositing",
  "generating",
  "downloading",
  "transcribing",
  "burning",
  "succeeded",
  "failed",
] as const;
export type JobStatus = (typeof JOB_STATUS)[number];

export const TERMINAL_JOB_STATUSES = new Set<JobStatus>(["succeeded", "failed"]);

// Realtime channel naming convention (SETUP-3 frozen).
// FE subscribes to `job:{id}` and receives LongJobMessage rows.
export const jobChannel = (jobId: string) => `job:${jobId}`;

// Tool class — used by the dispatcher to decide sync vs Trigger.dev execution.
export type ToolClass = "intelligence" | "deterministic" | "generation" | "kard_editing";

export type ToolMetadata = {
  name: string;
  description: string;
  class: ToolClass;
  latency: string;
  error_modes: string[];
  streaming?: string;
};
