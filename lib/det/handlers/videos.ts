// Temporary videos-row helpers used by DET handlers.
//
// DB agent owns lib/repo/* and has not shipped a videos repo yet (only
// lib/repo/jobs.ts is live). Rather than block DET-2..DET-11 on that, we
// keep this thin, inline module with exactly what DET needs — load a
// video by id, insert a derived child row. When DB ships lib/repo/videos.ts
// this module can be replaced with a one-line re-export.
//
// DO NOT grow the API here. If a DET handler needs more (listing by
// project, updating metadata, etc.), raise a handoff to DB.

import type { SupabaseClient } from "@supabase/supabase-js";
import { supabaseServer } from "@/lib/clients/supabase";
import type { Database } from "@/types/db";

type VideosClient = SupabaseClient<Database>;

export type VideoRow = Database["public"]["Tables"]["videos"]["Row"];
type VideoInsert = Database["public"]["Tables"]["videos"]["Insert"];

export type VideosDeps = { client?: VideosClient };

/** Fetch a video row by id. Throws if missing — DET handlers require it. */
export async function loadVideo(
  id: string,
  opts: VideosDeps = {},
): Promise<VideoRow> {
  const sb = opts.client ?? supabaseServer();
  const { data, error } = await sb.from("videos").select("*").eq("id", id).maybeSingle();
  if (error) throw new Error(`loadVideo(${id}) failed: ${error.message}`);
  if (!data) throw new Error(`loadVideo(${id}): not found`);
  return data;
}

export type InsertChildInput = {
  project_id: string;
  parent_id: string;
  /** Source type: derived covers every DET transformation. */
  source_type?: "derived";
  storage_key: string;
  video_url: string;
  duration_s: number;
  aspect_ratio?: string | null;
  prompt?: string | null;
};

/** Insert a derived child `videos` row. Used by trim, split, speed, etc. */
export async function insertChildVideo(
  input: InsertChildInput,
  opts: VideosDeps = {},
): Promise<VideoRow> {
  const sb = opts.client ?? supabaseServer();
  const payload: VideoInsert = {
    project_id: input.project_id,
    parent_id: input.parent_id,
    source_type: input.source_type ?? "derived",
    storage_key: input.storage_key,
    video_url: input.video_url,
    duration_s: input.duration_s,
    aspect_ratio: input.aspect_ratio ?? null,
    prompt: input.prompt ?? null,
  };
  const { data, error } = await sb.from("videos").insert(payload).select().single();
  if (error || !data) {
    throw new Error(`insertChildVideo failed: ${error?.message ?? "no row returned"}`);
  }
  return data;
}
