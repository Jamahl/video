import "server-only";
import type { Json } from "@/types/db";
import { supabaseServer, BUCKETS } from "@/lib/clients/supabase";
import { signStorageKey } from "@/lib/storage";

// VideosRepo — thin stub owned by INTEL until DB-4 lands a real repo layer.
// INTEL handlers depend on the interface, not the implementation, so DB-4
// can swap in the full version (transactions, version tree helpers, etc.)
// without churning tool code.
//
// DB-4 replacement contract: ship a VideosRepo that honours the same
// method surface. Extending with new methods is fine; renaming or
// changing semantics requires a handoff.

export type VideoRow = {
  id: string;
  project_id: string;
  video_url: string | null;
  storage_key: string | null;
  duration_s: number | null;
  aspect_ratio: string | null;
  source_type: string;
  shot_metadata_json: Json;
};

export type ShotMetadataCacheEntry = {
  hash: string;
  created_at: string;
  payload: Json;
};

// shot_metadata_json is a jsonb blob owned by multiple intelligence tools.
// We namespace tool cache under `cache.<hash>` so tools don't collide, and
// leave sibling keys for first-class fields like `shots` (from scene_detect).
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
  /** Fetch a single video row by id. Throws `video_not_found` if missing. */
  getById(video_id: string): Promise<VideoRow>;
  /**
   * Resolve a short-lived signed URL for playback. Uses `storage_key` when
   * present; falls back to `video_url` for externally hosted outputs.
   */
  getPlaybackUrl(video: VideoRow): Promise<string>;
  /** Read a cache entry for an intelligence-tool request hash. */
  readShotMetadataCache(video: VideoRow, hash: string): ShotMetadataCacheEntry | undefined;
  /**
   * Merge a cache entry into `videos.shot_metadata_json.cache`. Append-only
   * per frozen jobs-log conventions — existing entries for other hashes
   * are preserved.
   */
  writeShotMetadataCache(video_id: string, hash: string, payload: Json): Promise<void>;
  /**
   * Replace the `shots` list on `videos.shot_metadata_json`. Scene detection
   * is a whole-video operation, so the write is idempotent — re-running it
   * overwrites stale shots rather than merging.
   */
  setShots(video_id: string, shots: ShotMetadataShot[]): Promise<void>;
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
        "id, project_id, video_url, storage_key, duration_s, aspect_ratio, source_type, shot_metadata_json",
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
        // Fall back to video_url below if both are available.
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

let cached: VideosRepo | null = null;
export function defaultVideosRepo(): VideosRepo {
  if (!cached) cached = new SupabaseVideosRepo();
  return cached;
}

// Re-export the bucket constant that INTEL handlers use to decide where
// to route auxiliary assets (thumbnails, etc.). Kept here so tool code has
// a single import for "anything video-repo adjacent".
export { BUCKETS };

// Convenience helpers surfaced for consumers that only need the lightweight
// bits (mostly tests).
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
