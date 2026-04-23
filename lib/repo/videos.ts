import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { supabaseServer, BUCKETS } from "@/lib/clients/supabase";
import type { Database, Json } from "@/types/db";
import { signStorageKey } from "@/lib/storage";

// DB-4 — typed CRUD for `public.videos`.
//
// Videos are the primary artifact in the system. Every generation, edit, and
// derived clip inserts a new row. `parent_id` walks the version tree (DB-5),
// `storage_key` round-trips with `lib/storage.ts#parseStorageKey`.

type Client = SupabaseClient<Database>;

export type VideoRow = Database["public"]["Tables"]["videos"]["Row"];
export type VideoInsert = Database["public"]["Tables"]["videos"]["Insert"];
export type VideoUpdate = Database["public"]["Tables"]["videos"]["Update"];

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
  const { data, error } = await sb.from("videos").insert(payload).select().single();
  if (error || !data) {
    throw new Error(`createVideo failed: ${error?.message ?? "no row returned"}`);
  }
  return data;
}

export async function getVideo(
  id: string,
  opts: RepoOptions = {},
): Promise<VideoRow | null> {
  const sb = opts.client ?? supabaseServer();
  const { data, error } = await sb.from("videos").select("*").eq("id", id).maybeSingle();
  if (error) throw new Error(`getVideo(${id}) failed: ${error.message}`);
  return data ?? null;
}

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
  if (error) throw new Error(`videos.listByProject(${projectId}) failed: ${error.message}`);
  return data ?? [];
}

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
  if (error) throw new Error(`videos.listChildren(${parentId}) failed: ${error.message}`);
  return data ?? [];
}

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

// GEN-1 alias — callers should migrate to createVideo when convenient.
export type InsertVideoArgs = CreateVideoInput & { storage_key: string };
export async function insertVideo(args: InsertVideoArgs): Promise<VideoRow> {
  return createVideo(args);
}

// INTEL helpers — shot_metadata_json cache used by describe_video + scene_detect.
export type ShotMetadataCacheEntry = {
  hash: string;
  created_at: string;
  payload: Json;
};

export type ShotMetadataShot = {
  index: number;
  start_s: number;
  end_s: number;
  thumbnail_url?: string | null;
  thumbnail_storage_key?: string | null;
};

export type ShotMetadataJson = {
  cache?: Record<string, ShotMetadataCacheEntry>;
  shots?: ShotMetadataShot[];
  shots_updated_at?: string;
  [k: string]: unknown;
};

export interface VideosRepo {
  getById(video_id: string): Promise<VideoRow>;
  getPlaybackUrl(video: VideoRow): Promise<string>;
  readShotMetadataCache(video: VideoRow, hash: string): ShotMetadataCacheEntry | undefined;
  writeShotMetadataCache(video_id: string, hash: string, payload: Json): Promise<void>;
  setShots(video_id: string, shots: ShotMetadataShot[]): Promise<void>;
}
export function readShotMetadataCache(
  video: VideoRow,
  hash: string,
): ShotMetadataCacheEntry | undefined {
  const meta = (video.shot_metadata_json ?? {}) as ShotMetadataJson;
  return meta.cache?.[hash];
}

export async function writeShotMetadataCache(
  video_id: string,
  hash: string,
  payload: Json,
  opts: RepoOptions = {},
): Promise<void> {
  const sb = opts.client ?? supabaseServer();
  const { data: current, error: readErr } = await sb
    .from("videos")
    .select("shot_metadata_json")
    .eq("id", video_id)
    .single();
  if (readErr || !current) {
    throw new IntelError("video_not_found", `video ${video_id} not found on cache write`);
  }
  const meta = (current.shot_metadata_json ?? {}) as ShotMetadataJson;
  const next: ShotMetadataJson = {
    ...meta,
    cache: { ...(meta.cache ?? {}), [hash]: { hash, created_at: new Date().toISOString(), payload } },
  };
  const { error: writeErr } = await sb
    .from("videos")
    .update({ shot_metadata_json: next as unknown as Json })
    .eq("id", video_id);
  if (writeErr) {
    throw new IntelError(
      "video_not_found",
      `failed to update shot_metadata_json for ${video_id}: ${writeErr.message}`,
    );
  }
}

// INTEL interface — describe-video.ts depends on this for DI in tests.
export interface VideosRepo {
  getById(video_id: string): Promise<VideoRow>;
  getPlaybackUrl(video: VideoRow): Promise<string>;
  readShotMetadataCache(video: VideoRow, hash: string): ShotMetadataCacheEntry | undefined;
  writeShotMetadataCache(video_id: string, hash: string, payload: Json): Promise<void>;
}

class SupabaseVideosRepo implements VideosRepo {
  async getById(video_id: string): Promise<VideoRow> {
    const row = await getVideo(video_id);
    if (!row) throw new IntelError("video_not_found", `video ${video_id} not found`);
    return row;
  }

  async getPlaybackUrl(video: VideoRow): Promise<string> {
    if (video.storage_key) {
      try {
        return await signStorageKey(video.storage_key);
      } catch (err) {
        if (!video.video_url) {
          throw new IntelError(
            "video_not_found",
            err instanceof Error ? err.message : `could not sign ${video.storage_key}`,
          );
        }
      }
    }
    if (video.video_url) return video.video_url;
    throw new IntelError("video_not_found", `video ${video.id} has no storage_key or video_url`);
  }

  readShotMetadataCache(video: VideoRow, hash: string) {
    return readShotMetadataCache(video, hash);
  }

  async writeShotMetadataCache(video_id: string, hash: string, payload: Json): Promise<void> {
    return writeShotMetadataCache(video_id, hash, payload);
  }

  async setShots(video_id: string, shots: ShotMetadataShot[]): Promise<void> {
    const sb = supabaseServer();
    const { data: current, error: readErr } = await sb
      .from("videos")
      .select("shot_metadata_json")
      .eq("id", video_id)
      .single();
    if (readErr || !current) {
      throw new IntelError("video_not_found", `video ${video_id} not found on setShots`);
    }
    const meta = (current.shot_metadata_json ?? {}) as ShotMetadataJson;
    const next: ShotMetadataJson = {
      ...meta,
      shots,
      shots_updated_at: new Date().toISOString(),
    };
    const { error: writeErr } = await sb
      .from("videos")
      .update({ shot_metadata_json: next as unknown as Json })
      .eq("id", video_id);
    if (writeErr) {
      throw new IntelError(
        "video_not_found",
        `failed to update shots for ${video_id}: ${writeErr.message}`,
      );
    }
  }
}

let _repo: VideosRepo | null = null;
export function defaultVideosRepo(): VideosRepo {
  if (!_repo) _repo = new SupabaseVideosRepo();
  return _repo;
}

export async function getPlaybackUrl(video: VideoRow): Promise<string> {
  return defaultVideosRepo().getPlaybackUrl(video);
}

export class IntelError extends Error {
  code:
    | "video_not_found"
    | "vision_api_failed"
    | "no_audio_track"
    | "whisper_api_failed"
    | "codec_unsupported"
    | "ffmpeg_failed";
  constructor(code: IntelError["code"], message: string) {
    super(message);
    this.code = code;
    this.name = "IntelError";
  }
}

export { BUCKETS };
