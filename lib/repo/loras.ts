import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { supabaseServer } from "@/lib/clients/supabase";
import type { Database } from "@/types/db";

// LORA-1 stub for the loras repo. DB-4 owns the final shape.
// Signatures are deliberately minimal; DB-4 will extend (e.g. add pagination,
// soft-delete, joins). Keep the interface narrow so replacement is mechanical.

type SupabaseServerClient = SupabaseClient<Database>;

type LoraRow = Database["public"]["Tables"]["loras"]["Row"];
type LoraInsert = Database["public"]["Tables"]["loras"]["Insert"];
type LoraUpdate = Database["public"]["Tables"]["loras"]["Update"];

export type LoraStatus = "queued" | "training" | "ready" | "failed";

export type InsertLoraArgs = {
  video_id: string;
  subject_description: string;
  subject_hash: string;
  status?: LoraStatus;
  replicate_model_version?: string | null;
  training_seconds?: number | null;
  client?: SupabaseServerClient;
};

export async function insertLora(args: InsertLoraArgs): Promise<LoraRow> {
  const sb = args.client ?? supabaseServer();
  const payload: LoraInsert = {
    video_id: args.video_id,
    subject_description: args.subject_description,
    subject_hash: args.subject_hash,
    status: args.status ?? "queued",
    replicate_model_version: args.replicate_model_version ?? null,
    training_seconds: args.training_seconds ?? null,
  };
  const { data, error } = await sb.from("loras").insert(payload).select("*").single();
  if (error || !data) throw new Error(`insertLora failed: ${error?.message ?? "no data"}`);
  return data as LoraRow;
}

export type UpdateLoraArgs = {
  id: string;
  status?: LoraStatus;
  replicate_model_version?: string | null;
  training_seconds?: number | null;
  client?: SupabaseServerClient;
};

export async function updateLora(args: UpdateLoraArgs): Promise<LoraRow> {
  const sb = args.client ?? supabaseServer();
  const patch: LoraUpdate = {};
  if (args.status !== undefined) patch.status = args.status;
  if (args.replicate_model_version !== undefined)
    patch.replicate_model_version = args.replicate_model_version;
  if (args.training_seconds !== undefined) patch.training_seconds = args.training_seconds;
  const { data, error } = await sb
    .from("loras")
    .update(patch)
    .eq("id", args.id)
    .select("*")
    .single();
  if (error || !data) throw new Error(`updateLora failed: ${error?.message ?? "no data"}`);
  return data as LoraRow;
}

/** LORA-4 cache lookup: reuse a ready LoRA for the same (video, subject). */
export async function findLoraBySubjectHash(
  video_id: string,
  subject_hash: string,
  opts: { client?: SupabaseServerClient } = {},
): Promise<LoraRow | null> {
  const sb = opts.client ?? supabaseServer();
  const { data, error } = await sb
    .from("loras")
    .select("*")
    .eq("video_id", video_id)
    .eq("subject_hash", subject_hash)
    .eq("status", "ready")
    .order("created_at", { ascending: false })
    .limit(1);
  if (error) throw new Error(`findLoraBySubjectHash failed: ${error.message}`);
  return data && data.length > 0 ? (data[0] as LoraRow) : null;
}
