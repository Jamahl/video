// Canonical mock progress streams (SETUP-2).
// FROZEN at SETUP-3 — these are the events FE renders and ORC translates during mock runs.
// Shape matches PRD §E.4 LongJobMessage. A `delay_ms` field is layered on top for replay cadence.

import type { LongJobMessage, LongJobEvent } from "@/lib/tools/types";

export type MockEvent = LongJobMessage & { delay_ms: number };

export type MockStream = {
  tool_name: string;
  description: string;
  events: MockEvent[];
};

function ev(
  delay_ms: number,
  event: LongJobEvent,
  overrides: Omit<LongJobMessage, "event" | "tool_name" | "job_id"> = {},
): Omit<MockEvent, "tool_name" | "job_id"> {
  return { delay_ms, event, ...overrides };
}

// ---- generate_video (Wan 2.2, ~90 s budget) ----
export const MOCK_GENERATE_VIDEO: MockStream = {
  tool_name: "generate_video",
  description:
    "Wan 2.2 generation, 10s 9:16 clip. Fits PRD Example 1 cadence (queued → generating 12%-85% → downloading → completed).",
  events: [
    ev(0, "started", { message: "On it — generating takes about 90 seconds." }),
    ev(500, "stage", { stage: "queued", message: "Queued on Replicate." }),
    ev(3_000, "stage", { stage: "generating", pct: 12 }),
    ev(15_000, "stage", { stage: "generating", pct: 40 }),
    ev(30_000, "stage", { stage: "generating", pct: 65 }),
    ev(45_000, "stage", { stage: "generating", pct: 85 }),
    ev(55_000, "stage", { stage: "downloading" }),
    ev(
      60_000,
      "completed",
      {
        stage: "completed",
        payload: {
          video_id: "mock-gen-v1",
          video_url: "supabase://fixtures/mock-generate.mp4",
          thumb_url: "supabase://fixtures/mock-generate-thumb.jpg",
        },
      },
    ),
  ].map((e) => ({ ...e, tool_name: "generate_video", job_id: "mock-generate-video" })),
};

// ---- edit_region (recolor, success, no retry) ----
export const MOCK_EDIT_REGION_RECOLOR: MockStream = {
  tool_name: "edit_region",
  description:
    "KARD recolor success, matches PRD Example 3 (masking → keyframe_edit → propagating → verifying → completed, verify_score 4.4).",
  events: [
    ev(0, "started", { message: "On it — editing takes about 90 seconds." }),
    ev(500, "stage", { stage: "masking", message: "Masking jacket…" }),
    ev(6_000, "stage", {
      stage: "masking",
      payload: { mask_quality: 0.91 },
      message: "Mask quality 0.91.",
    }),
    ev(9_000, "stage", { stage: "keyframe_edit", message: "Editing reference frame…" }),
    ev(20_000, "stage", {
      stage: "propagating",
      pct: 30,
      message: "Propagating through video…",
    }),
    ev(35_000, "stage", { stage: "propagating", pct: 70 }),
    ev(45_000, "stage", { stage: "verifying", message: "Checking the result…" }),
    ev(50_000, "completed", {
      stage: "completed",
      payload: {
        video_id: "mock-edit-v1",
        video_url: "supabase://fixtures/mock-edit-region-recolor.mp4",
        verify_score: 4.4,
        retried: false,
      },
    }),
  ].map((e) => ({ ...e, tool_name: "edit_region", job_id: "mock-edit-region-recolor" })),
};

// ---- edit_region (recolor, verify fail → single auto-retry → pass) ----
export const MOCK_EDIT_REGION_RETRY: MockStream = {
  tool_name: "edit_region",
  description:
    "KARD recolor with one auto-retry. Verifies fail, retry stage emitted, second pass succeeds.",
  events: [
    ev(0, "started", { message: "On it — editing takes about 90 seconds." }),
    ev(500, "stage", { stage: "masking" }),
    ev(7_000, "stage", { stage: "keyframe_edit" }),
    ev(20_000, "stage", { stage: "propagating", pct: 55 }),
    ev(35_000, "stage", { stage: "verifying" }),
    ev(40_000, "retrying", {
      stage: "retrying",
      message: "First pass wasn't clean enough — retrying once.",
      payload: { first_verify_score: 3.2 },
    }),
    ev(42_000, "stage", { stage: "keyframe_edit" }),
    ev(55_000, "stage", { stage: "propagating", pct: 60 }),
    ev(70_000, "stage", { stage: "verifying" }),
    ev(78_000, "completed", {
      stage: "completed",
      payload: {
        video_id: "mock-edit-v1r",
        video_url: "supabase://fixtures/mock-edit-region-recolor-retry.mp4",
        verify_score: 4.2,
        retried: true,
      },
    }),
  ].map((e) => ({ ...e, tool_name: "edit_region", job_id: "mock-edit-region-retry" })),
};

// ---- edit_region (insert w/ scene graph, per PRD Example 4) ----
export const MOCK_EDIT_REGION_INSERT: MockStream = {
  tool_name: "edit_region",
  description:
    "KARD insert mode — scene_graph → masking → keyframe_edit → propagating → compositing → verifying.",
  events: [
    ev(0, "started", {
      message:
        "On it — inserts take about 2 minutes. I'll extract depth and lighting first.",
    }),
    ev(1_000, "stage", {
      stage: "scene_graph",
      message: "Depth-Anything v2 + GPT-4o scene reasoning.",
    }),
    ev(12_000, "stage", {
      stage: "scene_graph",
      payload: {
        recommended_placement: {
          x_pct: 55,
          y_pct: 40,
          depth_order: "mid-background behind tree",
          scale: 0.7,
        },
        lighting: { key: "upper-right", color_temp: 4800, shadow_offset: [35, 8] },
      },
    }),
    ev(15_000, "stage", { stage: "masking", message: "SAM2 on insertion region." }),
    ev(25_000, "stage", {
      stage: "keyframe_edit",
      message: "Flux Kontext + depth ControlNet.",
    }),
    ev(50_000, "stage", {
      stage: "propagating",
      pct: 60,
      message: "Wan VACE with depth conditioning.",
    }),
    ev(80_000, "stage", {
      stage: "compositing",
      message: "Synthesizing shadow from scene graph.",
    }),
    ev(90_000, "stage", { stage: "verifying" }),
    ev(100_000, "completed", {
      stage: "completed",
      payload: {
        video_id: "mock-insert-v1",
        video_url: "supabase://fixtures/mock-edit-region-insert.mp4",
        verify_score: 4.1,
        retried: false,
      },
    }),
  ].map((e) => ({ ...e, tool_name: "edit_region", job_id: "mock-edit-region-insert" })),
};

// ---- edit_region (terminal failure after retry) ----
export const MOCK_EDIT_REGION_FAIL: MockStream = {
  tool_name: "edit_region",
  description:
    "KARD recolor, verification fails after the single auto-retry. Matches E.5 playbook error 'verification_failed_after_retry'.",
  events: [
    ev(0, "started"),
    ev(500, "stage", { stage: "masking" }),
    ev(10_000, "stage", { stage: "keyframe_edit" }),
    ev(25_000, "stage", { stage: "propagating", pct: 60 }),
    ev(40_000, "stage", { stage: "verifying" }),
    ev(45_000, "retrying", { stage: "retrying" }),
    ev(60_000, "stage", { stage: "keyframe_edit" }),
    ev(75_000, "stage", { stage: "propagating", pct: 70 }),
    ev(90_000, "stage", { stage: "verifying" }),
    ev(95_000, "failed", {
      message: "verification_failed_after_retry",
      payload: { error_mode: "verification_failed_after_retry", last_verify_score: 3.1 },
    }),
  ].map((e) => ({ ...e, tool_name: "edit_region", job_id: "mock-edit-region-fail" })),
};

export const MOCK_STREAMS = {
  generate_video: MOCK_GENERATE_VIDEO,
  edit_region_recolor: MOCK_EDIT_REGION_RECOLOR,
  edit_region_retry: MOCK_EDIT_REGION_RETRY,
  edit_region_insert: MOCK_EDIT_REGION_INSERT,
  edit_region_fail: MOCK_EDIT_REGION_FAIL,
} as const;

export type MockStreamName = keyof typeof MOCK_STREAMS;

// Replay helper — yields events in real time using delay_ms, for FE / ORC demos.
export async function* replayMockStream(
  stream: MockStream,
  opts: { speed?: number; signal?: AbortSignal } = {},
): AsyncGenerator<MockEvent> {
  const speed = opts.speed ?? 1;
  let prev = 0;
  for (const event of stream.events) {
    if (opts.signal?.aborted) return;
    const wait = Math.max(0, event.delay_ms - prev) / speed;
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    yield { ...event, ts: new Date().toISOString() };
    prev = event.delay_ms;
  }
}
