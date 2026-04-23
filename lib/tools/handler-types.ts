// Long-tool handler contract (proposed by GEN-1, consumed by ORC-4).
//
// ORC-4 owns the dispatcher; this file freezes the shape a handler function
// takes so GEN / DET / KARD can be built independently. The dispatcher creates
// the `jobs` row, wires `emit` to the stage-logs writer + Realtime broadcast,
// and invokes the handler. Handlers must be pure of side effects except via
// `emit`, Replicate, and Supabase Storage / the DB.
//
// If ORC-4 needs to reshape this surface, call it out in the handoff and
// update callers together.

import type { LongJobEvent, LongJobMessage } from "@/lib/tools/types";

// Anything a handler needs to say to the FE goes through `emit`.
// `job_id` + `tool_name` are filled by the dispatcher — handlers provide the
// rest. `ts` is stamped by the emitter if absent.
export type LongToolEmitPayload = Omit<
  LongJobMessage,
  "job_id" | "tool_name"
> & {
  event: LongJobEvent;
};

export type LongToolEmit = (msg: LongToolEmitPayload) => Promise<void> | void;

export type LongToolContext = {
  job_id: string;
  project_id: string;
  tool_name: string;
  emit: LongToolEmit;
  signal?: AbortSignal;
};

export type LongToolHandler<TInput, TOutput> = (
  input: TInput,
  ctx: LongToolContext,
) => Promise<TOutput>;
