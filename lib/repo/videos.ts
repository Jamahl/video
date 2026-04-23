import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { supabaseServer } from "@/lib/clients/supabase";
import type { Database, Json } from "@/types/db";

// DB-4 — typed CRUD for `public.videos`.
//
// Videos are the primary artifact in the system. Every generation, edit, and
// derived clip inserts a new row. `parent_id` walks the version tree (DB-5),
// `storage_key` round-trips with `lib/storage.ts#parseStorageKey`.

type Client = SupabaseClient<Database>;

export type VideoRow = Database["public"]["Tables"]["videos"]["Row"];
export type VideoInsert = Database["public"]["Tables"]["videos"]["Insert"];
export type VideoUpdate = Database["public"]["Tables"]["videos"]["Update"];

/**
 * source_type domain from the CHECK constraint in supabase/migrations/0001_init.sql.
 * Mirrored here so callers get a narrow enum rather than `string`.
 */
export type VideoSourceType = "upload" | "generated" | "derived";

export type RepoOptions = { client?: Client };

export type CreateVideoInput = {
  project_id: string;
  source_type: VideoSourceType;
  parent_id?: string | null;
  prompt?: string | null;
  video_url?: string | null;
  thumb_url?: string | null;
  storage_key?: string | null;
  duration_s?: number | null;
  aspect_ratio?: string | null;
  shot_metadata_json?: Json;
  subject_lora_url?: string | null;
};

/** Insert a video row. Returns the created row. */
export async function createVideo(
  input: CreateVideoInput,
  opts: RepoOptions = {},
): Promise<VideoRow> {
  const sb = opts.client ?? supabaseServer();
  const payload: VideoInsert = {
    project_id: input.project_id,
    source_type: input.source_type,
    parent_id: input.parent_id ?? null,
    prompt: input.prompt ?? null,
    video_url: input.video_url ?? null,
    thumb_url: input.thumb_url ?? null,
    storage_key: input.storage_key ?? null,
    duration_s: input.duration_s ?? null,
    aspect_ratio: input.aspect_ratio ?? null,
    shot_metadata_json: input.shot_metadata_json ?? {},
    subject_lora_url: input.subject_lora_url ?? null,
  };
  const { data, error } = await sb
    .from("videos")
    .insert(payload)
    .select()
    .single();
  if (error || !data) {
    throw new Error(`createVideo failed: ${error?.message ?? "no row returned"}`);
  }
  return data;
}

/** Fetch a video by id. Returns null if not found. */
export async function getVideo(
  id: string,
  opts: RepoOptions = {},
): Promise<VideoRow | null> {
  const sb = opts.client ?? supabaseServer();
  const { data, error } = await sb
    .from("videos")
    .select("*")
    .eq("id", id)
    .maybeSingle();
  if (error) throw new Error(`getVideo(${id}) failed: ${error.message}`);
  return data ?? null;
}

/** List videos in a project, newest first. */
export async function listByProject(
  projectId: string,
  opts: RepoOptions & { limit?: number } = {},
): Promise<VideoRow[]> {
  const sb = opts.client ?? supabaseServer();
  let q = sb
    .from("videos")
    .select("*")
    .eq("project_id", projectId)
    .order("created_at", { ascending: false });
  if (opts.limit && opts.limit > 0) q = q.limit(opts.limit);
  const { data, error } = await q;
  if (error) {
    throw new Error(`videos.listByProject(${projectId}) failed: ${error.message}`);
  }
  return data ?? [];
}

/** List direct children of a video (one level — DB-5 version-tree walks the rest). */
export async function listChildren(
  parentId: string,
  opts: RepoOptions = {},
): Promise<VideoRow[]> {
  const sb = opts.client ?? supabaseServer();
  const { data, error } = await sb
    .from("videos")
    .select("*")
    .eq("parent_id", parentId)
    .order("created_at", { ascending: true });
  if (error) {
    throw new Error(`videos.listChildren(${parentId}) failed: ${error.message}`);
  }
  return data ?? [];
}

/**
 * Update storage_key — called when a generation handler uploads the final
 * MP4 to Supabase Storage. Splitting this from createVideo is the common
 * case: we insert the row before the upload completes so we can surface the
 * video in the UI with a "pending" thumbnail, then patch `storage_key` when
 * the bytes land.
 */
export async function setStorageKey(
  id: string,
  storageKey: string,
  opts: RepoOptions = {},
): Promise<VideoRow> {
  const sb = opts.client ?? supabaseServer();
  const { data, error } = await sb
    .from("videos")
    .update({ storage_key: storageKey })
    .eq("id", id)
    .select()
    .single();
  if (error || !data) {
    throw new Error(`setStorageKey(${id}) failed: ${error?.message ?? "no row returned"}`);
  }
  return data;
}

/** Patch multiple fields at once (keeps FE "rename + re-thumb" flows tidy). */
export async function updateVideo(
  id: string,
  patch: VideoUpdate,
  opts: RepoOptions = {},
): Promise<VideoRow> {
  const sb = opts.client ?? supabaseServer();
  const { data, error } = await sb
    .from("videos")
    .update(patch)
    .eq("id", id)
    .select()
    .single();
  if (error || !data) {
    throw new Error(`updateVideo(${id}) failed: ${error?.message ?? "no row returned"}`);
  }
  return data;
}
