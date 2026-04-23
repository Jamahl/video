import "server-only";
import type { z } from "zod";
import { sceneDetectInput } from "@/lib/tools/schemas";
import {
  defaultVideosRepo,
  IntelError,
  type ShotMetadataShot,
  type VideoRow,
  type VideosRepo,
} from "@/lib/repo/videos";
import { sampleFrameAt } from "@/lib/intel/keyframes";
import { detectShots, type Shot } from "@/lib/intel/scene-detect";
import { uploadObject } from "@/lib/storage";
import { BUCKETS, SIGNED_URL_TTL_SECONDS, supabaseServer } from "@/lib/clients/supabase";

// Handler for `scene_detect` (INTEL-2).
//   - ffmpeg scene filter (gt(scene,0.3)) parses cut timestamps.
//   - One thumbnail per shot uploaded to the `thumbs` bucket.
//   - Writes `shots` + `shots_updated_at` onto videos.shot_metadata_json.
//
// NOTE: boss brief originally called for a Trigger.dev Python container with
// PySceneDetect. Latest guidance pivoted to ffmpeg-in-Node for prototype
// speed. Keeping the interface identical so a Python implementation can
// swap in later without changing consumers.

export type SceneDetectInput = z.infer<typeof sceneDetectInput>;

export type SceneDetectOutput = {
  shots: Array<{
    index: number;
    start_s: number;
    end_s: number;
    thumbnail_url: string | null;
  }>;
};

export type SceneDetectDeps = {
  repo?: VideosRepo;
  /** Override the shot detector for tests. */
  detectShotsFn?: (url: string) => Promise<Shot[]>;
  /** Upload one thumbnail per shot. Returns the signed playback URL. */
  uploadThumbnail?: (
    video_id: string,
    shot: Shot,
    png: Buffer,
  ) => Promise<{ url: string; storage_key: string }>;
  /** Sample a single thumbnail frame at midpoint of a shot. */
  sampleThumbnail?: (url: string, t_s: number) => Promise<Buffer>;
};

export async function sceneDetect(
  raw: unknown,
  deps: SceneDetectDeps = {},
): Promise<SceneDetectOutput> {
  const input = sceneDetectInput.parse(raw);
  const repo = deps.repo ?? defaultVideosRepo();
  const detect = deps.detectShotsFn ?? ((url) => detectShots(url));
  const sampleThumb = deps.sampleThumbnail ?? defaultSampleThumbnail;
  const uploadThumb = deps.uploadThumbnail ?? defaultUploadThumbnail;

  const video = await repo.getById(input.video_id);
  const url = await repo.getPlaybackUrl(video);

  let shots: Shot[];
  try {
    shots = await detect(url);
  } catch (err) {
    if (err instanceof IntelError) throw err;
    const msg = err instanceof Error ? err.message : String(err);
    throw new IntelError("codec_unsupported", `scene detection failed: ${msg}`);
  }
  if (shots.length === 0) {
    // Fall back to a single shot spanning the full clip so downstream tools
    // always get a non-empty shots array.
    shots = [{ index: 0, start_s: 0, end_s: video.duration_s ?? 0 }];
  }

  const persisted: ShotMetadataShot[] = [];
  const outputShots: SceneDetectOutput["shots"] = [];
  for (const shot of shots) {
    const mid = midpoint(shot);
    let thumbnail_url: string | null = null;
    let thumbnail_storage_key: string | null = null;
    try {
      const png = await sampleThumb(url, mid);
      const up = await uploadThumb(video.id, shot, png);
      thumbnail_url = up.url;
      thumbnail_storage_key = up.storage_key;
    } catch (err) {
      // A thumbnail failure should not fail the whole tool — record the
      // shot boundaries and continue. ORC can see this in the job log.
      const msg = err instanceof Error ? err.message : String(err);
      thumbnail_url = null;
      thumbnail_storage_key = null;
      persistThumbnailError(video.id, shot.index, msg);
    }
    persisted.push({
      index: shot.index,
      start_s: shot.start_s,
      end_s: shot.end_s,
      thumbnail_url,
      thumbnail_storage_key,
    });
    outputShots.push({
      index: shot.index,
      start_s: shot.start_s,
      end_s: shot.end_s,
      thumbnail_url,
    });
  }

  await repo.setShots(video.id, persisted);
  return { shots: outputShots };
}

function midpoint(shot: Shot): number {
  const mid = (shot.start_s + shot.end_s) / 2;
  // Nudge away from exact boundary so ffmpeg `-ss` lands inside the shot.
  return Math.max(shot.start_s + 0.05, mid);
}

async function defaultSampleThumbnail(url: string, t_s: number): Promise<Buffer> {
  return sampleFrameAt(url, t_s);
}

async function defaultUploadThumbnail(
  video_id: string,
  shot: Shot,
  png: Buffer,
): Promise<{ url: string; storage_key: string }> {
  const path = `${video_id}/${String(shot.index).padStart(3, "0")}.png`;
  const uploaded = await uploadObject(BUCKETS.thumbs, path, png, {
    contentType: "image/png",
    upsert: true,
  });
  const sb = supabaseServer();
  const { data, error } = await sb.storage
    .from(BUCKETS.thumbs)
    .createSignedUrl(uploaded.path, SIGNED_URL_TTL_SECONDS.playback);
  if (error || !data?.signedUrl) {
    throw new IntelError(
      "ffmpeg_failed",
      `thumb sign failed for ${uploaded.path}: ${error?.message ?? "unknown"}`,
    );
  }
  return { url: data.signedUrl, storage_key: uploaded.storageKey };
}

// Best-effort breadcrumb. Handlers normally would push a stage log entry;
// the dispatcher (ORC-3) owns that surface, so at this layer we just stash
// a console line tagged with the video id so an operator can correlate.
function persistThumbnailError(video_id: string, shot_index: number, message: string): void {
  console.warn(`[scene_detect] thumbnail failed video=${video_id} shot=${shot_index}: ${message}`);
}

// Helper used by the handler signature above (keeps VideoRow import live).
export type { VideoRow };
