// Videos repo — STUB, ships properly in DB-4.
//
// GEN-1 needs a `videos` row inserted at the end of a generation. This stub
// does the minimum correct insert so the prototype demo (Week-1 gate) runs.
// DB-4 will replace it with a richer module covering parent-child linking,
// version numbering, and signed-URL caching. When DB-4 lands, swap imports;
// the call signature here is what GEN expects the real module to expose.

import "server-only";
import { supabaseServer } from "@/lib/clients/supabase";
import type { TablesInsert } from "@/types/db";

export type VideoSourceType = "generated" | "upload" | "edited";

export type InsertVideoArgs = {
  project_id: string;
  source_type: VideoSourceType;
  storage_key: string;
  video_url?: string | null;
  thumb_url?: string | null;
  prompt?: string | null;
  aspect_ratio?: string | null;
  duration_s?: number | null;
  parent_id?: string | null;
};

export type VideoRow = {
  id: string;
  project_id: string;
  source_type: string;
  storage_key: string | null;
  video_url: string | null;
  thumb_url: string | null;
};

export async function insertVideo(args: InsertVideoArgs): Promise<VideoRow> {
  const supabase = supabaseServer();
  const insert: TablesInsert<"videos"> = {
    project_id: args.project_id,
    source_type: args.source_type,
    storage_key: args.storage_key,
    video_url: args.video_url ?? null,
    thumb_url: args.thumb_url ?? null,
    prompt: args.prompt ?? null,
    aspect_ratio: args.aspect_ratio ?? null,
    duration_s: args.duration_s ?? null,
    parent_id: args.parent_id ?? null,
  };
  const { data, error } = await supabase
    .from("videos")
    .insert(insert)
    .select("id, project_id, source_type, storage_key, video_url, thumb_url")
    .single();
  if (error) throw new Error(`insertVideo failed: ${error.message}`);
  return data as VideoRow;
}
