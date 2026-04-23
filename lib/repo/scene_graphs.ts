import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { supabaseServer } from "@/lib/clients/supabase";
import type { Database, Json } from "@/types/db";

// DB-4 — typed CRUD for `public.scene_graphs` (PRD §5 Stage 3.5).
//
// Each video gets at most one scene graph for the prototype; the SG track
// keys lookups by video_id. We don't enforce uniqueness in SQL because
// the post-prototype plan supports versioned graphs — but for now repos
// surface a "latest" helper.

type Client = SupabaseClient<Database>;

export type SceneGraphRow = Database["public"]["Tables"]["scene_graphs"]["Row"];
export type SceneGraphInsert =
  Database["public"]["Tables"]["scene_graphs"]["Insert"];
export type SceneGraphUpdate =
  Database["public"]["Tables"]["scene_graphs"]["Update"];

export type RepoOptions = { client?: Client };

export type CreateSceneGraphInput = {
  video_id: string;
  depth_map_url?: string | null;
  camera_json?: Json;
  ground_plane_json?: Json;
  lighting_json?: Json;
  recommended_placement_json?: Json | null;
};

export async function createSceneGraph(
  input: CreateSceneGraphInput,
  opts: RepoOptions = {},
): Promise<SceneGraphRow> {
  const sb = opts.client ?? supabaseServer();
  const payload: SceneGraphInsert = {
    video_id: input.video_id,
    depth_map_url: input.depth_map_url ?? null,
    camera_json: input.camera_json ?? {},
    ground_plane_json: input.ground_plane_json ?? {},
    lighting_json: input.lighting_json ?? {},
    recommended_placement_json: input.recommended_placement_json ?? null,
  };
  const { data, error } = await sb
    .from("scene_graphs")
    .insert(payload)
    .select()
    .single();
  if (error || !data) {
    throw new Error(`createSceneGraph failed: ${error?.message ?? "no row returned"}`);
  }
  return data;
}

export async function getSceneGraph(
  id: string,
  opts: RepoOptions = {},
): Promise<SceneGraphRow | null> {
  const sb = opts.client ?? supabaseServer();
  const { data, error } = await sb
    .from("scene_graphs")
    .select("*")
    .eq("id", id)
    .maybeSingle();
  if (error) throw new Error(`getSceneGraph(${id}) failed: ${error.message}`);
  return data ?? null;
}

/** Return the latest scene graph for a video, or null if none exists. */
export async function getLatestForVideo(
  videoId: string,
  opts: RepoOptions = {},
): Promise<SceneGraphRow | null> {
  const sb = opts.client ?? supabaseServer();
  const { data, error } = await sb
    .from("scene_graphs")
    .select("*")
    .eq("video_id", videoId)
    .order("created_at", { ascending: false })
    .limit(1);
  if (error) {
    throw new Error(
      `scene_graphs.getLatestForVideo(${videoId}) failed: ${error.message}`,
    );
  }
  const rows = data ?? [];
  return rows[0] ?? null;
}

/** Patch fields after a longer SG pipeline finishes. */
export async function updateSceneGraph(
  id: string,
  patch: SceneGraphUpdate,
  opts: RepoOptions = {},
): Promise<SceneGraphRow> {
  const sb = opts.client ?? supabaseServer();
  const { data, error } = await sb
    .from("scene_graphs")
    .update(patch)
    .eq("id", id)
    .select()
    .single();
  if (error || !data) {
    throw new Error(`updateSceneGraph(${id}) failed: ${error?.message ?? "no row returned"}`);
  }
  return data;
}
