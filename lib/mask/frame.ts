import "server-only";
import { replicate } from "@/lib/clients/replicate";
import { normalizeUrls } from "@/lib/mask/parse";
import type { AnchorFrame } from "@/lib/mask/types";
import { modelId } from "@/lib/mask/versions";

/**
 * Extract a single anchor frame from a video URL at `tSeconds`.
 *
 * Implementation: calls `fofr/video-to-frames` at fps=1 and selects the frame
 * whose index is closest to `tSeconds`. fofr/video-to-frames does not support
 * single-frame extraction natively, so this over-produces slightly for short
 * clips. Fine for prototype video lengths (PRD §1: ≤30 s).
 *
 * Replicate responses for this model come back as a `FileOutput[]` in the
 * official SDK (>=1.0). We normalize to plain URL strings here so downstream
 * callers (Florence-2, SAM2) can pass the URL directly to other Replicate
 * models.
 */
export async function extractAnchorFrame(
  videoUrl: string,
  tSeconds: number,
): Promise<AnchorFrame> {
  const fps = Math.max(1, Math.min(4, chooseFps(tSeconds)));
  const output = await replicate().run(modelId("videoToFrames"), {
    input: {
      video: videoUrl,
      fps,
      extract_all_frames: false,
    },
  });
  const urls = normalizeUrls(output);
  if (urls.length === 0) {
    throw new Error(
      `extractAnchorFrame: fofr/video-to-frames returned no frames for ${videoUrl}`,
    );
  }
  // Frames from fofr/video-to-frames are 0-indexed at the chosen fps.
  // Pick the frame index closest to tSeconds * fps, clamped to [0, len-1].
  const idealIdx = Math.round(tSeconds * fps);
  const idx = clamp(idealIdx, 0, urls.length - 1);
  return {
    imageUrl: urls[idx],
    tSeconds,
    frameIndex: idx,
  };
}

function chooseFps(tSeconds: number): number {
  // For t=0 (most common) fps=1 is enough. For non-integer timestamps we bump
  // to fps=2 so we can land within ±0.25 s of the requested frame.
  return Number.isInteger(tSeconds) ? 1 : 2;
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, n));
}

