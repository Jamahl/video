import "server-only";
import type { Json, TablesInsert } from "@/types/db";
import { supabaseServer, BUCKETS } from "@/lib/clients/supabase";
import { signStorageKey } from "@/lib/storage";

export type VideoSourceType = "generated" | "upload" | "edited";

export type VideoRow = {
  id: string;
  project_id: string;
  video_url: string | null;
  storage_key: string | null;
  duration_s: number | null;
  aspect_ratio: string | null;
  source_type: string;
  thumb_url: string | null;
  shot_metadata_json: Json;
};

export type ShotMetadataCacheEntry = {
  hash: string;
  created_at: string;
  payload: Json;
};

export type ShotMetadataJson = {
  cache?: Record<string, ShotMetadataCacheEntry>;
  [k: string]: unknown;
};

export interface VideosRepo {
  getById(video_id: string): Promise<VideoRow>;
  getPlaybackUrl(video: VideoRow): Promise<string>;
  readShotMetadataCache(video: VideoRow, hash: string): ShotMetadataCacheEntry | undefined;
  writeShotMetadataCache(video_id: string, hash: string, payload: Json): Promise<void>;
}

export function readShotMetadataCache(
  video: VideoRow,
  hash: string,
): ShotMetadataCacheEntry | undefined {
  const meta = (video.shot_metadata_json ?? {}) as ShotMetadataJson;
  return meta.cache?.[hash];
}

class SupabaseVideosRepo implements VideosRepo {
  async getById(video_id: string): Promise<VideoRow> {
    const sb = supabaseServer();
    const { data, error } = await sb
      .from("videos")
      .select(
        "id, project_id, video_url, storage_key, duration_s, aspect_ratio, source_type, thumb_url, shot_metadata_json",
      )
      .eq("id", video_id)
      .single();
    if (error || !data) {
      throw new IntelError("video_not_found", `video ${video_id} not found`);
    }
    return data as VideoRow;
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
    throw new IntelError(
      "video_not_found",
      `video ${video.id} has no storage_key or video_url`,
    );
  }

  readShotMetadataCache(video: VideoRow, hash: string) {
    return readShotMetadataCache(video, hash);
  }

  async writeShotMetadataCache(video_id: string, hash: string, payload: Json): Promise<void> {
    const sb = supabaseServer();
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
      cache: {
        ...(meta.cache ?? {}),
        [hash]: { hash, created_at: new Date().toISOString(), payload },
      },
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
}

let cached: VideosRepo | null = null;
export function defaultVideosRepo(): VideosRepo {
  if (!cached) cached = new SupabaseVideosRepo();
  return cached;
}

export { BUCKETS };

export async function getVideo(video_id: string): Promise<VideoRow> {
  return defaultVideosRepo().getById(video_id);
}

export async function getPlaybackUrl(video: VideoRow): Promise<string> {
  return defaultVideosRepo().getPlaybackUrl(video);
}

export async function writeShotMetadataCache(
  video_id: string,
  hash: string,
  payload: Json,
): Promise<void> {
  return defaultVideosRepo().writeShotMetadataCache(video_id, hash, payload);
}

// GEN-1 interface — insertVideo used by generate_video handler.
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
    .select("id, project_id, source_type, storage_key, video_url, thumb_url, duration_s, aspect_ratio, shot_metadata_json")
    .single();
  if (error) throw new Error(`insertVideo failed: ${error.message}`);
  return data as VideoRow;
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
