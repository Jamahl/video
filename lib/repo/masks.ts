import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { supabaseServer } from "@/lib/clients/supabase";
import type { Database } from "@/types/db";

// DB-4 — typed CRUD for `public.masks`.
//
// Mask rows cache SAM2 / Florence-2 outputs keyed by (video_id, prompt_hash).
// MASK-6 reuses a mask when the same (video, hash) arrives again, skipping
// the expensive Replicate roundtrip — so `findByHash` is the hot path.

type Client = SupabaseClient<Database>;

export type MaskRow = Database["public"]["Tables"]["masks"]["Row"];
export type MaskInsert = Database["public"]["Tables"]["masks"]["Insert"];
export type MaskUpdate = Database["public"]["Tables"]["masks"]["Update"];

/** `source` CHECK constraint from 0001_init.sql. */
export type MaskSource = "text" | "point";

export type RepoOptions = { client?: Client };

export type CreateMaskInput = {
  video_id: string;
  object_description: string;
  prompt_hash: string;
  source?: MaskSource;
  sam2_output_url?: string | null;
  quality_score?: number | null;
  coverage_frames?: number | null;
};

export async function createMask(
  input: CreateMaskInput,
  opts: RepoOptions = {},
): Promise<MaskRow> {
  const sb = opts.client ?? supabaseServer();
  const payload: MaskInsert = {
    video_id: input.video_id,
    object_description: input.object_description,
    prompt_hash: input.prompt_hash,
    source: input.source ?? "text",
    sam2_output_url: input.sam2_output_url ?? null,
    quality_score: input.quality_score ?? null,
    coverage_frames: input.coverage_frames ?? null,
  };
  const { data, error } = await sb
    .from("masks")
    .insert(payload)
    .select()
    .single();
  if (error || !data) {
    throw new Error(`createMask failed: ${error?.message ?? "no row returned"}`);
  }
  return data;
}

export async function getMask(
  id: string,
  opts: RepoOptions = {},
): Promise<MaskRow | null> {
  const sb = opts.client ?? supabaseServer();
  const { data, error } = await sb
    .from("masks")
    .select("*")
    .eq("id", id)
    .maybeSingle();
  if (error) throw new Error(`getMask(${id}) failed: ${error.message}`);
  return data ?? null;
}

/** List every mask attached to a video, newest first. */
export async function listByVideo(
  videoId: string,
  opts: RepoOptions = {},
): Promise<MaskRow[]> {
  const sb = opts.client ?? supabaseServer();
  const { data, error } = await sb
    .from("masks")
    .select("*")
    .eq("video_id", videoId)
    .order("created_at", { ascending: false });
  if (error) {
    throw new Error(`masks.listByVideo(${videoId}) failed: ${error.message}`);
  }
  return data ?? [];
}

/**
 * Cache lookup keyed by (video_id, prompt_hash). Returns the most recent
 * match (creation time ties broken in insert order). Returns null when the
 * cache misses so MASK-6 can fall through to SAM2.
 */
export async function findByHash(
  videoId: string,
  promptHash: string,
  opts: RepoOptions = {},
): Promise<MaskRow | null> {
  const sb = opts.client ?? supabaseServer();
  const { data, error } = await sb
    .from("masks")
    .select("*")
    .eq("video_id", videoId)
    .eq("prompt_hash", promptHash)
    .order("created_at", { ascending: false })
    .limit(1);
  if (error) {
    throw new Error(
      `masks.findByHash(${videoId}, ${promptHash}) failed: ${error.message}`,
    );
  }
  const rows = data ?? [];
  return rows[0] ?? null;
}

/**
 * Patch score / coverage / sam2_output_url once the async SAM2 run finishes.
 */
export async function updateMask(
  id: string,
  patch: MaskUpdate,
  opts: RepoOptions = {},
): Promise<MaskRow> {
  const sb = opts.client ?? supabaseServer();
  const { data, error } = await sb
    .from("masks")
    .update(patch)
    .eq("id", id)
    .select()
    .single();
  if (error || !data) {
    throw new Error(`updateMask(${id}) failed: ${error?.message ?? "no row returned"}`);
  }
  return data;
}
