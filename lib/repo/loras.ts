import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { supabaseServer } from "@/lib/clients/supabase";
import type { Database } from "@/types/db";

// DB-4 — typed CRUD for `public.loras` (per-clip subject LoRA cache).
//
// Status lifecycle (CHECK constraint in 0001_init.sql):
//   queued → training → ready
//                    └→ failed
// LORA-3 looks up cached entries by (video_id, subject_hash) before kicking
// off a new Replicate training run.

type Client = SupabaseClient<Database>;

export type LoraRow = Database["public"]["Tables"]["loras"]["Row"];
export type LoraInsert = Database["public"]["Tables"]["loras"]["Insert"];
export type LoraUpdate = Database["public"]["Tables"]["loras"]["Update"];

export type LoraStatus = "queued" | "training" | "ready" | "failed";

export type RepoOptions = { client?: Client };

export type CreateLoraInput = {
  video_id: string;
  subject_description: string;
  subject_hash: string;
  status?: LoraStatus;
  replicate_model_version?: string | null;
  training_seconds?: number | null;
};

export async function createLora(
  input: CreateLoraInput,
  opts: RepoOptions = {},
): Promise<LoraRow> {
  const sb = opts.client ?? supabaseServer();
  const payload: LoraInsert = {
    video_id: input.video_id,
    subject_description: input.subject_description,
    subject_hash: input.subject_hash,
    status: input.status ?? "queued",
    replicate_model_version: input.replicate_model_version ?? null,
    training_seconds: input.training_seconds ?? null,
  };
  const { data, error } = await sb
    .from("loras")
    .insert(payload)
    .select()
    .single();
  if (error || !data) {
    throw new Error(`createLora failed: ${error?.message ?? "no row returned"}`);
  }
  return data;
}

export async function getLora(
  id: string,
  opts: RepoOptions = {},
): Promise<LoraRow | null> {
  const sb = opts.client ?? supabaseServer();
  const { data, error } = await sb
    .from("loras")
    .select("*")
    .eq("id", id)
    .maybeSingle();
  if (error) throw new Error(`getLora(${id}) failed: ${error.message}`);
  return data ?? null;
}

/**
 * Cache lookup: latest matching (video_id, subject_hash) row, regardless of
 * status. Callers decide whether a `failed` cached entry warrants a retry.
 */
export async function findByHash(
  videoId: string,
  subjectHash: string,
  opts: RepoOptions = {},
): Promise<LoraRow | null> {
  const sb = opts.client ?? supabaseServer();
  const { data, error } = await sb
    .from("loras")
    .select("*")
    .eq("video_id", videoId)
    .eq("subject_hash", subjectHash)
    .order("created_at", { ascending: false })
    .limit(1);
  if (error) {
    throw new Error(
      `loras.findByHash(${videoId}, ${subjectHash}) failed: ${error.message}`,
    );
  }
  const rows = data ?? [];
  return rows[0] ?? null;
}

/** All loras attached to a video, newest first. */
export async function listByVideo(
  videoId: string,
  opts: RepoOptions = {},
): Promise<LoraRow[]> {
  const sb = opts.client ?? supabaseServer();
  const { data, error } = await sb
    .from("loras")
    .select("*")
    .eq("video_id", videoId)
    .order("created_at", { ascending: false });
  if (error) {
    throw new Error(`loras.listByVideo(${videoId}) failed: ${error.message}`);
  }
  return data ?? [];
}

/** Move the lora through its lifecycle. */
export async function setStatus(
  id: string,
  status: LoraStatus,
  patch: Pick<LoraUpdate, "replicate_model_version" | "training_seconds"> = {},
  opts: RepoOptions = {},
): Promise<LoraRow> {
  const sb = opts.client ?? supabaseServer();
  const update: LoraUpdate = { status, ...patch };
  const { data, error } = await sb
    .from("loras")
    .update(update)
    .eq("id", id)
    .select()
    .single();
  if (error || !data) {
    throw new Error(`setStatus(${id}) failed: ${error?.message ?? "no row returned"}`);
  }
  return data;
}
