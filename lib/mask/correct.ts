import "server-only";
import { createHash } from "node:crypto";

import { BUCKETS } from "@/lib/clients/supabase";
import { extractAnchorFrame as realExtractAnchorFrame } from "@/lib/mask/frame";
import { parsePngSize } from "@/lib/mask/png-size";
import { propagateMaskFromPoint as realPropagateFromPoint } from "@/lib/mask/sam2";
import { refineMatte as realRefineMatte } from "@/lib/mask/rvm";
import {
  createMask as realCreateMask,
  type MaskRow,
} from "@/lib/repo/masks";
import {
  defaultVideosRepo,
  type VideosRepo,
} from "@/lib/repo/videos";
import {
  getSignedUrl as realGetSignedUrl,
  uploadObject as realUploadObject,
  type UploadResult,
} from "@/lib/storage";

// MASK-5: point-prompt mask regeneration.
//
// A user clicked somewhere on the player because the text-derived mask was
// bad. We re-run SAM2 at the clicked coordinate + frame_t, push the result
// through RVM for edge consistency with MASK-4, persist under
// `masks/<video_id>/point_<hash>/matte.mp4`, and record a `masks` row with
// `source='point'`. PRD target: one click switches to a correct mask in <10s.
// SAM2 + RVM are live, so real latency is closer to 30-60s on cold start.

export type CorrectMaskInput = {
  video_id: string;
  /** 0–100 % horizontal position on the anchor frame. */
  x_pct: number;
  /** 0–100 % vertical position on the anchor frame. */
  y_pct: number;
  /** Seconds into the video at which the click lands (frame_t). */
  frame_t: number;
  /** Caller's original text prompt — stored on the masks row for cache alignment. */
  object_description?: string;
  /**
   * Optional client-side frame dimensions. When provided we skip the PNG
   * anchor probe — saves a Replicate round-trip (fofr/video-to-frames).
   */
  frame_width?: number;
  frame_height?: number;
};

export type CorrectMaskOutput = {
  mask_id: string;
  mask_url: string;
  quality_score: number;
  coverage_frames: number;
  sam2_selection_url: string;
  matte_source_url: string;
  storage_key: string;
  prompt_hash: string;
  click_px: { x: number; y: number };
  frame_size: { width: number; height: number };
};

export type CorrectMaskDeps = {
  extractAnchorFrame?: typeof realExtractAnchorFrame;
  propagateFromPoint?: typeof realPropagateFromPoint;
  refine?: typeof realRefineMatte;
  fetch?: typeof fetch;
  upload?: (
    path: string,
    body: Uint8Array,
    contentType: string,
  ) => Promise<UploadResult>;
  sign?: (path: string) => Promise<string>;
  createMaskRow?: typeof realCreateMask;
  videosRepo?: VideosRepo;
};

const MIN_MATTE_BYTES = 4_000;

export class MaskCorrectError extends Error {
  constructor(
    readonly code:
      | "invalid_input"
      | "video_not_found"
      | "frame_size_probe_failed"
      | "sam2_api_failed"
      | "rvm_api_failed"
      | "low_confidence_mask"
      | "download_failed"
      | "upload_failed"
      | "repo_failed",
    message: string,
    readonly cause?: unknown,
  ) {
    super(message);
    this.name = "MaskCorrectError";
  }
}

/**
 * Run the MASK-5 pipeline end-to-end. Callers (the POST /api/mask/correct
 * route + tests) drive it with a full `CorrectMaskInput`.
 */
export async function correctMask(
  input: CorrectMaskInput,
  deps: CorrectMaskDeps = {},
): Promise<CorrectMaskOutput> {
  validateInput(input);

  const extractAnchorFrame = deps.extractAnchorFrame ?? realExtractAnchorFrame;
  const propagateFromPoint = deps.propagateFromPoint ?? realPropagateFromPoint;
  const refine = deps.refine ?? realRefineMatte;
  const fetchFn = deps.fetch ?? fetch;
  const upload =
    deps.upload ??
    (async (path, body, contentType) =>
      realUploadObject(BUCKETS.masks, path, body, {
        contentType,
        upsert: true,
      }));
  const sign = deps.sign ?? ((path: string) => realGetSignedUrl(BUCKETS.masks, path));
  const createMaskRow = deps.createMaskRow ?? realCreateMask;
  const videosRepo = deps.videosRepo ?? defaultVideosRepo();

  // Resolve video + playback URL.
  const video = await videosRepo.getById(input.video_id).catch((err) => {
    throw new MaskCorrectError("video_not_found", toMessage(err), err);
  });
  const videoUrl = await videosRepo.getPlaybackUrl(video).catch((err) => {
    throw new MaskCorrectError("video_not_found", toMessage(err), err);
  });

  // Resolve the frame size. Caller can pass width/height to skip the probe.
  let frameSize: { width: number; height: number };
  if (
    isPositiveInt(input.frame_width) &&
    isPositiveInt(input.frame_height)
  ) {
    frameSize = {
      width: input.frame_width!,
      height: input.frame_height!,
    };
  } else {
    frameSize = await probeFrameSize(
      videoUrl,
      input.frame_t,
      extractAnchorFrame,
      fetchFn,
    );
  }

  const clickPx = {
    x: Math.round((input.x_pct / 100) * frameSize.width),
    y: Math.round((input.y_pct / 100) * frameSize.height),
  };

  // SAM2 at the click.
  const propagated = await propagateFromPoint(
    videoUrl,
    clickPx,
    input.frame_t,
  ).catch((err) => {
    throw new MaskCorrectError("sam2_api_failed", toMessage(err), err);
  });

  // RVM edge refinement (parity with MASK-4).
  const refined = await refine(
    {
      videoUrl,
      maskVideoUrl: propagated.maskVideoUrl,
      outputType: "alpha-mask",
    },
    {},
  ).catch((err) => {
    throw new MaskCorrectError("rvm_api_failed", toMessage(err), err);
  });

  // Download + persist.
  const bytes = await downloadBytes(refined.matteUrl, fetchFn);
  if (bytes.byteLength < MIN_MATTE_BYTES) {
    throw new MaskCorrectError(
      "low_confidence_mask",
      `matte=${bytes.byteLength}B (< ${MIN_MATTE_BYTES})`,
    );
  }
  const contentType = inferContentType(refined.matteUrl);
  const ext = contentType === "video/webm" ? "webm" : "mp4";
  const promptHash = hashClick(input);
  const path = `${input.video_id}/point_${promptHash}/matte.${ext}`;
  const uploaded = await upload(path, bytes, contentType).catch((err) => {
    throw new MaskCorrectError("upload_failed", toMessage(err), err);
  });
  const maskUrl = await sign(uploaded.path).catch((err) => {
    throw new MaskCorrectError("upload_failed", toMessage(err), err);
  });

  const qualityScore = computePointQualityScore({
    matteBytes: bytes.byteLength,
  });

  const row: MaskRow = await createMaskRow({
    video_id: input.video_id,
    object_description:
      input.object_description?.trim() ||
      `point(${input.x_pct.toFixed(1)}%,${input.y_pct.toFixed(1)}%,t=${input.frame_t.toFixed(2)}s)`,
    prompt_hash: promptHash,
    source: "point",
    sam2_output_url: uploaded.storageKey,
    quality_score: qualityScore,
    coverage_frames: null,
  }).catch((err) => {
    throw new MaskCorrectError("repo_failed", toMessage(err), err);
  });

  return {
    mask_id: row.id,
    mask_url: maskUrl,
    quality_score: qualityScore,
    coverage_frames: 0,
    sam2_selection_url: propagated.maskVideoUrl,
    matte_source_url: refined.matteUrl,
    storage_key: uploaded.storageKey,
    prompt_hash: promptHash,
    click_px: clickPx,
    frame_size: frameSize,
  };
}

// ----- helpers --------------------------------------------------------------

function validateInput(input: CorrectMaskInput): void {
  if (!input.video_id) {
    throw new MaskCorrectError("invalid_input", "video_id required");
  }
  if (!isPctInRange(input.x_pct)) {
    throw new MaskCorrectError(
      "invalid_input",
      `x_pct must be 0–100 (got ${input.x_pct})`,
    );
  }
  if (!isPctInRange(input.y_pct)) {
    throw new MaskCorrectError(
      "invalid_input",
      `y_pct must be 0–100 (got ${input.y_pct})`,
    );
  }
  if (!Number.isFinite(input.frame_t) || input.frame_t < 0) {
    throw new MaskCorrectError(
      "invalid_input",
      `frame_t must be >=0 (got ${input.frame_t})`,
    );
  }
}

function isPctInRange(n: number): boolean {
  return Number.isFinite(n) && n >= 0 && n <= 100;
}

function isPositiveInt(n: number | undefined): n is number {
  return typeof n === "number" && Number.isInteger(n) && n > 0;
}

export function hashClick(input: CorrectMaskInput): string {
  // Keep the click precision at 0.1% × 1ms — plenty for a cache key and
  // deterministic across retries.
  const key = [
    input.video_id,
    input.x_pct.toFixed(1),
    input.y_pct.toFixed(1),
    input.frame_t.toFixed(3),
    input.object_description?.trim().toLowerCase() ?? "",
  ].join("|");
  return createHash("sha256").update(key).digest("hex");
}

export function computePointQualityScore(x: {
  matteBytes: number;
}): number {
  if (x.matteBytes < MIN_MATTE_BYTES) return 0;
  // Point clicks don't have a Florence-equivalent confidence signal. Default
  // to 0.9 on a non-empty matte — the user explicitly picked the pixel.
  return 0.9;
}

async function probeFrameSize(
  videoUrl: string,
  frame_t: number,
  extractAnchorFrame: (videoUrl: string, tSeconds: number) => Promise<{ imageUrl: string }>,
  fetchFn: typeof fetch,
): Promise<{ width: number; height: number }> {
  let anchor: { imageUrl: string };
  try {
    anchor = await extractAnchorFrame(videoUrl, frame_t);
  } catch (err) {
    throw new MaskCorrectError(
      "frame_size_probe_failed",
      `extractAnchorFrame failed: ${toMessage(err)}`,
      err,
    );
  }
  // Only need the first 32 bytes. Some CDNs honor Range, some don't — a
  // small-body fetch is fine either way.
  let res: Response;
  try {
    res = await fetchFn(anchor.imageUrl, {
      headers: { Range: "bytes=0-31" },
    });
  } catch (err) {
    throw new MaskCorrectError(
      "frame_size_probe_failed",
      `fetch anchor failed: ${toMessage(err)}`,
      err,
    );
  }
  if (!res.ok && res.status !== 206) {
    throw new MaskCorrectError(
      "frame_size_probe_failed",
      `anchor fetch status ${res.status}`,
    );
  }
  const buf = new Uint8Array(await res.arrayBuffer());
  const size = parsePngSize(buf);
  if (!size) {
    throw new MaskCorrectError(
      "frame_size_probe_failed",
      `could not parse PNG header from anchor (${buf.length}B)`,
    );
  }
  return size;
}

async function downloadBytes(
  url: string,
  fetchFn: typeof fetch,
): Promise<Uint8Array> {
  let res: Response;
  try {
    res = await fetchFn(url);
  } catch (err) {
    throw new MaskCorrectError(
      "download_failed",
      `fetch ${url}: ${toMessage(err)}`,
      err,
    );
  }
  if (!res.ok) {
    throw new MaskCorrectError(
      "download_failed",
      `${res.status} ${res.statusText} (${url})`,
    );
  }
  const buf = await res.arrayBuffer();
  return new Uint8Array(buf);
}

function inferContentType(url: string): string {
  const lower = url.toLowerCase();
  if (lower.includes(".webm")) return "video/webm";
  return "video/mp4";
}

function toMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
