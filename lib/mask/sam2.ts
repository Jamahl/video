import "server-only";
import { replicate } from "@/lib/clients/replicate";
import { log } from "@/lib/log";
import { normalizeUrls } from "@/lib/mask/parse";
import type { BoundingBox } from "@/lib/mask/types";
import { modelId } from "@/lib/mask/versions";

// Default framerate hint for initFrameT → frame-index conversion.
// Prototype videos are ≤30 s at 24–30 fps (PRD §1). 30 is the SAM2 demo default.
const DEFAULT_FPS_HINT = 30;

export type PropagateMaskOptions = {
  /**
   * Native framerate of the source video. Used to convert `initFrameT`
   * (seconds) into SAM2's `click_frames` index. Defaults to 30. When a clip's
   * actual fps differs, pass the true value — index drift compounds over
   * longer clips.
   */
  videoFpsHint?: number;
  /**
   * Output every Nth frame of the mask. Prototype default 1 (all frames) for
   * VACE compatibility. Bumping this trades resolution for latency.
   */
  outputFrameInterval?: number;
  /**
   * Output video fps. Defaults to 30.
   */
  outputFps?: number;
  /**
   * Human-readable label for the object we're segmenting — Replicate uses
   * this to name mask layers. Defaults to "target".
   */
  objectLabel?: string;
};

export type PropagateMaskResult = {
  /**
   * CDN URL of the binary mask video (webm/mp4). Lives on Replicate's CDN
   * for ~24 h. MASK-4 mirrors this into the `masks` bucket for persistence.
   */
  maskVideoUrl: string;
  /** Full list of output URIs from SAM2 — single-element for `output_video=true`. */
  outputs: string[];
  /** Frame index used for the click prompt. */
  clickFrameIndex: number;
  /** Click coordinate used (bbox center, rounded). */
  clickCoordinate: { x: number; y: number };
};

/**
 * MASK-2: SAM2 video propagation wrapper.
 *
 * Converts a Florence-2 bbox into a single foreground click at the bbox
 * centre, runs `meta/sam-2-video` with a binary mask output, and returns the
 * mask-video URL. Uses Replicate's click-based prompt API because SAM2-video
 * on Replicate does not accept bbox prompts.
 *
 * Prototype simplification: one positive click at the bbox centre. If the
 * centre falls on background (e.g. an annulus-shaped object), the caller
 * should use MASK-5's point-prompt correction endpoint to retry.
 */
export async function propagateMask(
  videoUrl: string,
  initBbox: BoundingBox,
  initFrameT = 0,
  options: PropagateMaskOptions = {},
): Promise<PropagateMaskResult> {
  if (!videoUrl) throw new Error("propagateMask: videoUrl is required");
  const fps = options.videoFpsHint ?? DEFAULT_FPS_HINT;
  const clickFrameIndex = Math.max(0, Math.round(initFrameT * fps));
  const clickCoordinate = bboxCenter(initBbox);
  const label = options.objectLabel?.trim() || "target";

  const output = await replicate().run(modelId("sam2Video"), {
    input: {
      input_video: videoUrl,
      click_coordinates: `[${clickCoordinate.x},${clickCoordinate.y}]`,
      click_frames: String(clickFrameIndex),
      click_labels: "1",
      click_object_ids: label,
      mask_type: "binary",
      output_video: true,
      video_fps: options.outputFps ?? 30,
      output_frame_interval: options.outputFrameInterval ?? 1,
    },
  });

  const urls = normalizeUrls(output);
  if (urls.length === 0) {
    throw new Error(
      `propagateMask: sam-2-video returned no output (video=${videoUrl}, frame=${clickFrameIndex})`,
    );
  }
  log.info(
    {
      videoUrl,
      clickFrameIndex,
      clickCoordinate,
      outputs: urls.length,
    },
    "sam2: propagation complete",
  );
  return {
    maskVideoUrl: urls[0],
    outputs: urls,
    clickFrameIndex,
    clickCoordinate,
  };
}

/**
 * Point-prompt variant used by MASK-5 (`/api/mask/correct`). Skips the bbox
 * step and clicks a user-supplied coordinate directly.
 */
export async function propagateMaskFromPoint(
  videoUrl: string,
  point: { x: number; y: number },
  initFrameT = 0,
  options: PropagateMaskOptions = {},
): Promise<PropagateMaskResult> {
  const fps = options.videoFpsHint ?? DEFAULT_FPS_HINT;
  const clickFrameIndex = Math.max(0, Math.round(initFrameT * fps));
  const label = options.objectLabel?.trim() || "target";
  const output = await replicate().run(modelId("sam2Video"), {
    input: {
      input_video: videoUrl,
      click_coordinates: `[${Math.round(point.x)},${Math.round(point.y)}]`,
      click_frames: String(clickFrameIndex),
      click_labels: "1",
      click_object_ids: label,
      mask_type: "binary",
      output_video: true,
      video_fps: options.outputFps ?? 30,
      output_frame_interval: options.outputFrameInterval ?? 1,
    },
  });
  const urls = normalizeUrls(output);
  if (urls.length === 0) {
    throw new Error(
      `propagateMaskFromPoint: sam-2-video returned no output (video=${videoUrl})`,
    );
  }
  return {
    maskVideoUrl: urls[0],
    outputs: urls,
    clickFrameIndex,
    clickCoordinate: { x: Math.round(point.x), y: Math.round(point.y) },
  };
}

export function bboxCenter(bbox: BoundingBox): { x: number; y: number } {
  return {
    x: Math.round((bbox.x1 + bbox.x2) / 2),
    y: Math.round((bbox.y1 + bbox.y2) / 2),
  };
}
