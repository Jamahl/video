import "server-only";
import { randomUUID } from "node:crypto";

import { replicate } from "@/lib/clients/replicate";
import { BUCKETS } from "@/lib/clients/supabase";
import {
  defaultTtlSeconds,
  getSignedUrl,
  uploadObject,
  type UploadResult,
} from "@/lib/storage";

// PRD §5 Stage 3.5 lists "Depth-Anything v2 or Marigold (Replicate)".
// The Depth-Anything v2 weights on Replicate are image-only (e.g. chenxwh/depth-anything-v2).
// chenxwh/depth-any-video (NeurIPS 2024) is the video-native evolution of the same line
// and is the correct pin for per-frame video depth. See docs/sg-1-pr-readme.md.
export const DEPTH_ANY_VIDEO_MODEL = "chenxwh/depth-any-video";
export const DEPTH_ANY_VIDEO_VERSION =
  "4055afe2aba32ab3d2dbccc4fabb240bf643db7fe56f33c1f9535d948b219495";
export const DEPTH_ANY_VIDEO_REF =
  `${DEPTH_ANY_VIDEO_MODEL}:${DEPTH_ANY_VIDEO_VERSION}` as const;

export type DepthRunInput = {
  videoUrl: string;
  maxResolution?: number;
  numFrames?: number;
};

export type DepthRunResult = {
  depthAssetUrl: string;
  storageKey: string;
  path: string;
  bucket: typeof BUCKETS.depth;
  modelRef: typeof DEPTH_ANY_VIDEO_REF;
  modelVersion: typeof DEPTH_ANY_VIDEO_VERSION;
};

export type DepthRunDeps = {
  runModel?: (ref: string, opts: { input: object }) => Promise<unknown>;
  fetchOutput?: (url: string) => Promise<ArrayBuffer>;
  upload?: (path: string, body: ArrayBuffer, contentType: string) => Promise<UploadResult>;
  sign?: (path: string, ttlSeconds: number) => Promise<string>;
  randomId?: () => string;
};

export class DepthRunError extends Error {
  readonly code = "depth_api_failed";
  constructor(message: string, readonly cause?: unknown) {
    super(message);
    this.name = "DepthRunError";
  }
}

export async function runDepthAnyVideo(
  { videoUrl, maxResolution = 1024, numFrames = 32 }: DepthRunInput,
  deps: DepthRunDeps = {},
): Promise<DepthRunResult> {
  if (!videoUrl) throw new DepthRunError("videoUrl required");
  if (numFrames % 2 !== 0) {
    throw new DepthRunError("num_frames must be even per model schema");
  }

  const runModel = deps.runModel ?? defaultRunModel;
  const fetchOutput = deps.fetchOutput ?? defaultFetchOutput;
  const upload = deps.upload ?? defaultUpload;
  const sign = deps.sign ?? defaultSign;
  const newId = deps.randomId ?? randomUUID;

  const id = newId();
  const path = `${id}/depth.mp4`;

  let raw: unknown;
  try {
    raw = await runModel(DEPTH_ANY_VIDEO_REF, {
      input: {
        input_image_or_video: videoUrl,
        input_is_video: true,
        num_frames: numFrames,
        max_resolution: maxResolution,
      },
    });
  } catch (err) {
    throw new DepthRunError("replicate.run failed", err);
  }

  const outputUrl = coerceOutputUrl(raw);
  if (!outputUrl) throw new DepthRunError("replicate returned no output url");

  let body: ArrayBuffer;
  try {
    body = await fetchOutput(outputUrl);
  } catch (err) {
    throw new DepthRunError("failed to download depth output", err);
  }

  let uploaded: UploadResult;
  try {
    uploaded = await upload(path, body, "video/mp4");
  } catch (err) {
    throw new DepthRunError("failed to upload depth asset", err);
  }

  let depthAssetUrl: string;
  try {
    depthAssetUrl = await sign(uploaded.path, defaultTtlSeconds(BUCKETS.depth));
  } catch (err) {
    throw new DepthRunError("failed to sign depth asset url", err);
  }

  return {
    depthAssetUrl,
    storageKey: uploaded.storageKey,
    path: uploaded.path,
    bucket: BUCKETS.depth,
    modelRef: DEPTH_ANY_VIDEO_REF,
    modelVersion: DEPTH_ANY_VIDEO_VERSION,
  };
}

export function coerceOutputUrl(raw: unknown): string | null {
  if (!raw) return null;
  if (typeof raw === "string") return raw;
  if (Array.isArray(raw)) {
    for (const item of raw) {
      const u = coerceOutputUrl(item);
      if (u) return u;
    }
    return null;
  }
  if (typeof raw === "object") {
    const r = raw as Record<string, unknown>;
    if (typeof r.url === "function") {
      try {
        const out = (r.url as () => unknown)();
        return out instanceof URL ? out.toString() : typeof out === "string" ? out : null;
      } catch {
        return null;
      }
    }
    if (typeof r.url === "string") return r.url;
    if (typeof r.output === "string") return r.output;
  }
  return null;
}

async function defaultRunModel(ref: string, opts: { input: object }): Promise<unknown> {
  return replicate().run(ref as `${string}/${string}:${string}`, opts);
}

async function defaultFetchOutput(url: string): Promise<ArrayBuffer> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`fetch ${url} → ${res.status}`);
  return res.arrayBuffer();
}

async function defaultUpload(
  path: string,
  body: ArrayBuffer,
  contentType: string,
): Promise<UploadResult> {
  return uploadObject(BUCKETS.depth, path, body, { contentType, upsert: true });
}

async function defaultSign(path: string, ttlSeconds: number): Promise<string> {
  return getSignedUrl(BUCKETS.depth, path, { expiresIn: ttlSeconds });
}
