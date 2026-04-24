// mask_object handler (MASK-4). Week-2 gate owner.
//
// Pipeline, emits one stage per step:
//   started
//     → masking      (Florence-2 grounding on anchor frame 0)
//     → propagating  (SAM2 video propagation from bbox centre click)
//     → compositing  (RVM edge refinement — soft alpha matte)
//     → downloading  (Replicate CDN → masks bucket)
//     → verifying    (compute quality_score + write masks row)
//   completed
//
// Returns the PRD §E.2 `mask_object` output shape:
//   { mask_id, mask_url, quality_score, coverage_frames, … }
//
// RVM on Replicate runs end-to-end on the source video and does not
// consume the SAM2 mask (see lib/mask/README.md). The prototype therefore
// persists RVM's alpha-mask as the final `mask_url` and records SAM2's
// selection URL alongside as `sam2_selection_url` for downstream fusion.

import "server-only";
import { createHash } from "node:crypto";

import type { z } from "zod";

import { BUCKETS } from "@/lib/clients/supabase";
import { groundText as realGroundText } from "@/lib/mask/florence2";
import { propagateMask as realPropagateMask } from "@/lib/mask/sam2";
import { refineMatte as realRefineMatte } from "@/lib/mask/rvm";
import type { GroundResult } from "@/lib/mask/types";
import {
  createMask as realCreateMask,
  findByHash as realFindMaskByHash,
  type MaskRow,
} from "@/lib/repo/masks";
import {
  defaultVideosRepo,
  type VideosRepo,
} from "@/lib/repo/videos";
import {
  getSignedUrl as realGetSignedUrl,
  signStorageKey as realSignStorageKey,
  uploadObject as realUploadObject,
  type UploadResult,
} from "@/lib/storage";
import type { HandlerFn } from "@/lib/tools/dispatch";
import { maskObjectInput } from "@/lib/tools/schemas";

export type MaskObjectInput = z.infer<typeof maskObjectInput>;

export type MaskObjectOutput = {
  mask_id: string;
  mask_url: string;
  quality_score: number;
  coverage_frames: number;
  /** Replicate CDN URL of SAM2's binary selection (pre-fusion). Kept for KARD fusion. */
  sam2_selection_url: string;
  /** Anchor frame URL Florence-2 grounded against. */
  anchor_frame_url: string;
  /** Proxy confidence from Florence-2 (see `lib/mask/florence2.ts`). */
  florence_confidence: number;
  /** Storage key for the persisted matte. */
  storage_key: string;
  prompt_hash: string;
  /**
   * MASK-6 cache hit indicator. `true` when the mask was loaded from a prior
   * `masks` row keyed by (video_id, prompt_hash) — pipeline did not run.
   * Cached responses omit `sam2_selection_url`, `anchor_frame_url`, and
   * `florence_confidence` because those are runtime-only signals.
   */
  cached: boolean;
};

export type MaskObjectDeps = {
  ground?: typeof realGroundText;
  propagate?: typeof realPropagateMask;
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
  /** MASK-6 — lookup keyed by (video_id, prompt_hash). */
  findMaskByHash?: typeof realFindMaskByHash;
  /** MASK-6 — sign a `<bucket>/<path>` storage key directly (cache hits). */
  signStorageKey?: typeof realSignStorageKey;
  /** Clock override for deterministic tests. */
  now?: () => Date;
};

/**
 * Empirically calibrated lower bound on a valid alpha-mask MP4/WEBM from RVM.
 * Clips below this are almost always empty/blank.
 */
const MIN_MATTE_BYTES = 4_000;

export function makeMaskObjectHandler(deps: MaskObjectDeps = {}): HandlerFn {
  const ground = deps.ground ?? realGroundText;
  const propagate = deps.propagate ?? realPropagateMask;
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
  const findMaskByHash = deps.findMaskByHash ?? realFindMaskByHash;
  const signStorageKey = deps.signStorageKey ?? realSignStorageKey;

  return async (rawArgs, ctx): Promise<MaskObjectOutput> => {
    const args = maskObjectInput.parse(rawArgs);
    const promptHash = hashPrompt(args.video_id, args.object_description);

    // MASK-6 — cache lookup. Same (video_id, object_description) returns the
    // prior mask without spending a Replicate cent. Invalidation is implicit:
    // edits create a new `videos` row (new video_id) → new prompt_hash.
    const cachedRow = await findMaskByHash(args.video_id, promptHash).catch(
      () => null,
    );
    if (cachedRow && cachedRow.sam2_output_url) {
      await ctx.emitStage("verifying", {
        message: "cache hit — reusing prior mask",
        payload: {
          mask_id: cachedRow.id,
          prompt_hash: promptHash,
          cached: true,
        },
      });
      const cachedUrl = await signStorageKey(cachedRow.sam2_output_url);
      return {
        mask_id: cachedRow.id,
        mask_url: cachedUrl,
        quality_score: cachedRow.quality_score ?? 0,
        coverage_frames: cachedRow.coverage_frames ?? 0,
        sam2_selection_url: "",
        anchor_frame_url: "",
        florence_confidence: 0,
        storage_key: cachedRow.sam2_output_url,
        prompt_hash: promptHash,
        cached: true,
      };
    }

    // Stage 1 — masking (grounding).
    await ctx.emitStage("masking", {
      message: `Grounding "${args.object_description}"`,
      payload: { video_id: args.video_id, prompt_hash: promptHash },
    });

    const video = await videosRepo.getById(args.video_id);
    const videoUrl = await videosRepo.getPlaybackUrl(video);

    let grounded: GroundResult;
    try {
      grounded = await ground(videoUrl, args.object_description, 0);
    } catch (err) {
      throw toMaskError("mask_failed", err);
    }
    if (grounded.confidence <= 0 || grounded.candidates.length === 0) {
      throw new Error(`object_not_found:${args.object_description}`);
    }

    // Stage 2 — propagating (SAM2).
    await ctx.emitStage("propagating", {
      message: "SAM2 propagating bbox",
      payload: {
        florence_confidence: grounded.confidence,
        bbox: grounded.bbox,
        anchor_frame_url: grounded.anchor.imageUrl,
      },
    });
    const propagated = await propagate(videoUrl, grounded.bbox, 0).catch(
      (err) => {
        throw toMaskError("sam2_api_failed", err);
      },
    );

    // Stage 3 — compositing (RVM refinement).
    await ctx.emitStage("compositing", {
      message: "RVM edge refinement",
      payload: {
        sam2_output_url: propagated.maskVideoUrl,
        output_type: "alpha-mask",
      },
    });
    const refined = await refine(
      {
        videoUrl,
        maskVideoUrl: propagated.maskVideoUrl,
        outputType: "alpha-mask",
      },
      {},
    ).catch((err) => {
      throw toMaskError("rvm_api_failed", err);
    });

    // Stage 4 — downloading + uploading.
    await ctx.emitStage("downloading", {
      message: "Persisting matte to masks bucket",
      payload: { matte_source: refined.matteUrl },
    });
    const bytes = await downloadBytes(refined.matteUrl, fetchFn);
    if (bytes.byteLength < MIN_MATTE_BYTES) {
      throw new Error(
        `low_confidence_mask: matte=${bytes.byteLength}B (< ${MIN_MATTE_BYTES})`,
      );
    }
    const contentType = inferContentType(refined.matteUrl);
    const fileExt = contentType === "video/webm" ? "webm" : "mp4";
    const path = `${args.video_id}/${promptHash}/matte.${fileExt}`;
    const uploaded = await upload(path, bytes, contentType);
    const maskUrl = await sign(uploaded.path);

    // Stage 5 — verifying (quality + repo write).
    const qualityScore = computeQualityScore({
      florenceConfidence: grounded.confidence,
      matteBytes: bytes.byteLength,
      candidateCount: grounded.candidates.length,
    });
    await ctx.emitStage("verifying", {
      message: "Writing masks row",
      payload: { quality_score: qualityScore },
    });

    const row: MaskRow = await createMaskRow({
      video_id: args.video_id,
      object_description: args.object_description,
      prompt_hash: promptHash,
      source: "text",
      sam2_output_url: uploaded.storageKey,
      quality_score: qualityScore,
      coverage_frames: null,
    });

    return {
      mask_id: row.id,
      mask_url: maskUrl,
      quality_score: qualityScore,
      coverage_frames: 0,
      sam2_selection_url: propagated.maskVideoUrl,
      anchor_frame_url: grounded.anchor.imageUrl,
      florence_confidence: grounded.confidence,
      storage_key: uploaded.storageKey,
      prompt_hash: promptHash,
      cached: false,
    };
  };
}

export const maskObjectHandler = makeMaskObjectHandler();

// ----- helpers --------------------------------------------------------------

/** Stable hash of `(video_id, object_description)` for the masks cache key. */
export function hashPrompt(
  video_id: string,
  object_description: string,
): string {
  return createHash("sha256")
    .update(`${video_id}|${object_description.trim().toLowerCase()}`)
    .digest("hex");
}

/**
 * Quality-score proxy for the Week-2 gate.
 *   Florence confidence × non-empty-matte indicator.
 * Ambiguous groundings (confidence 0.7 — multiple candidates) round down.
 * Returning 0 tells MASK-4 callers to surface `low_confidence_mask`.
 */
export function computeQualityScore(x: {
  florenceConfidence: number;
  matteBytes: number;
  candidateCount: number;
}): number {
  if (x.florenceConfidence <= 0) return 0;
  if (x.matteBytes < MIN_MATTE_BYTES) return 0;
  const ambiguityPenalty = x.candidateCount > 1 ? 0.1 : 0;
  return clamp(x.florenceConfidence - ambiguityPenalty, 0, 1);
}

async function downloadBytes(
  url: string,
  fetchFn: typeof fetch,
): Promise<Uint8Array> {
  const res = await fetchFn(url);
  if (!res.ok) {
    throw new Error(`download_failed: ${res.status} ${res.statusText} (${url})`);
  }
  const buf = await res.arrayBuffer();
  return new Uint8Array(buf);
}

function inferContentType(url: string): string {
  const lower = url.toLowerCase();
  if (lower.includes(".webm")) return "video/webm";
  if (lower.includes(".mp4")) return "video/mp4";
  // RVM default output is MP4; accept either.
  return "video/mp4";
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, n));
}

function toMaskError(code: string, cause: unknown): Error {
  const message = cause instanceof Error ? cause.message : String(cause);
  const err = new Error(`${code}: ${message}`);
  (err as { cause?: unknown }).cause = cause;
  return err;
}
