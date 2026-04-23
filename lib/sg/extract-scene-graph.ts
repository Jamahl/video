import "server-only";
import type { z } from "zod";

import { extractSceneGraphInput } from "@/lib/tools/schemas";
import type { HandlerContext, HandlerFn } from "@/lib/tools/dispatch";
import type { Json } from "@/types/db";

import { defaultVideosRepo, IntelError, type VideosRepo } from "@/lib/repo/videos";
import { sampleKeyframes, type SampledKeyframe } from "@/lib/intel/keyframes";

import {
  runDepthAnyVideo,
  DepthRunError,
  DEPTH_ANY_VIDEO_REF,
  type DepthRunResult,
} from "@/lib/models/depth";
import {
  runSceneReasoning,
  SceneReasoningError,
  SCENE_REASONING_MODEL,
  type Camera,
  type Lighting,
  type RecommendedPlacement,
  type SceneReasoningResult,
} from "@/lib/models/scene-reasoning";
import { fitGroundPlane, type DepthFrame, type GroundPlane } from "@/lib/sg/ground-plane";
import {
  createSceneGraph,
  type CreateSceneGraphInput,
  type SceneGraphRow,
} from "@/lib/repo/scene_graphs";

// SG-4 — `extract_scene_graph` tool.
//
// Orchestrates SG-1 (Depth-Any-Video on Replicate), SG-2 (GPT-4o scene
// reasoning), and SG-3 (classical ground-plane fit), persists the result to
// `public.scene_graphs` (DB-4), and emits progress through the dispatcher's
// HandlerContext. Called automatically inside edit_region for mode='insert'
// or 'replace_background' (KARD-10/11); rarely called directly.

export type ExtractSceneGraphRaw = z.input<typeof extractSceneGraphInput>;
export type ExtractSceneGraphInput = z.infer<typeof extractSceneGraphInput>;

export type ExtractSceneGraphGroundPlane = {
  y_horizon_px: number;
  normal: [number, number, number];
  horizon_y_ratio: number;
  ground_depth_mean: number;
  source: "fitted" | "fallback";
};

export type ExtractSceneGraphOutput = {
  scene_graph_id: string;
  depth_map_url: string;
  camera: Camera;
  ground_plane: ExtractSceneGraphGroundPlane;
  lighting: Lighting;
  recommended_placement: RecommendedPlacement;
  model_versions: {
    depth: typeof DEPTH_ANY_VIDEO_REF;
    scene_reasoning: typeof SCENE_REASONING_MODEL;
  };
};

export type ExtractSceneGraphDeps = {
  videos?: VideosRepo;
  runDepth?: (args: { videoUrl: string }) => Promise<DepthRunResult>;
  runReasoning?: (args: {
    frameUrls: string[];
    proposedObject?: string;
  }) => Promise<SceneReasoningResult>;
  sampleFrames?: (videoUrl: string, n: number) => Promise<SampledKeyframe[]>;
  /**
   * Decode the depth video into raw depth frames for ground-plane fitting.
   * Returns [] when decoding isn't available — SG-4 falls back to a neutral
   * ground plane in that case. Prototype default: no decoder wired.
   */
  decodeDepthFrames?: (depthAssetUrl: string) => Promise<DepthFrame[]>;
  createSceneGraph?: (
    input: CreateSceneGraphInput,
  ) => Promise<SceneGraphRow>;
  /** Number of frames sampled for GPT-4o scene reasoning. Default 4. */
  n_frames?: number;
  /** Frame height assumed when falling back to a neutral ground plane. Default 720. */
  fallback_frame_height?: number;
};

export class SceneGraphError extends Error {
  readonly code: "depth_api_failed" | "vision_api_failed" | "video_not_found";
  constructor(
    code: SceneGraphError["code"],
    message: string,
    readonly cause?: unknown,
  ) {
    super(message);
    this.code = code;
    this.name = "SceneGraphError";
  }
}

const DEFAULT_N_FRAMES = 4;
const FALLBACK_FRAME_HEIGHT = 720;

export async function extractSceneGraph(
  raw: unknown,
  deps: ExtractSceneGraphDeps = {},
  ctx?: HandlerContext,
): Promise<ExtractSceneGraphOutput> {
  const input = extractSceneGraphInput.parse(raw);
  const n_frames = deps.n_frames ?? DEFAULT_N_FRAMES;

  const videos = deps.videos ?? defaultVideosRepo();
  const runDepth = deps.runDepth ?? runDepthAnyVideo;
  const runReasoning = deps.runReasoning ?? runSceneReasoning;
  const sampleFrames = deps.sampleFrames ?? defaultSampleFrames;
  const decodeDepthFrames =
    deps.decodeDepthFrames ?? defaultDecodeDepthFrames;
  const saveSceneGraph = deps.createSceneGraph ?? createSceneGraph;

  // 1. Fetch video + playback URL.
  let videoUrl: string;
  try {
    const video = await videos.getById(input.video_id);
    videoUrl = await videos.getPlaybackUrl(video);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new SceneGraphError("video_not_found", message, err);
  }

  await ctx?.emitStage("scene_graph", {
    message: "Extracting scene graph (depth + reasoning + ground plane).",
    payload: { substage: "start", n_frames },
  });

  // 2. Depth (SG-1) + keyframe sampling run in parallel — depth is the slow
  // leg, ~5-10s; frame sampling is ffmpeg-local, ~1s.
  const depthPromise: Promise<DepthRunResult> = runDepth({ videoUrl }).catch(
    (err) => {
      if (err instanceof DepthRunError) {
        throw new SceneGraphError("depth_api_failed", err.message, err);
      }
      throw new SceneGraphError(
        "depth_api_failed",
        err instanceof Error ? err.message : String(err),
        err,
      );
    },
  );
  const framesPromise: Promise<SampledKeyframe[]> = sampleFrames(
    videoUrl,
    n_frames,
  );

  const [depth, frames] = await Promise.all([depthPromise, framesPromise]);

  await ctx?.emitStage("scene_graph", {
    message: "Depth map ready.",
    payload: {
      substage: "depth_ready",
      depth_map_url: depth.depthAssetUrl,
      model: depth.modelRef,
    },
  });

  // 3. SG-2 scene reasoning on sampled frames (data URIs — GPT-4o vision).
  const frameUrls = frames.map((f) => sampledKeyframeToDataUri(f));
  const reasoning = await runReasoning({
    frameUrls,
    proposedObject: input.proposed_object_description,
  }).catch((err) => {
    if (err instanceof SceneReasoningError) {
      throw new SceneGraphError("vision_api_failed", err.message, err);
    }
    throw new SceneGraphError(
      "vision_api_failed",
      err instanceof Error ? err.message : String(err),
      err,
    );
  });

  await ctx?.emitStage("scene_graph", {
    message: "Scene reasoning done.",
    payload: {
      substage: "reasoning_done",
      model: reasoning.model,
      proposed_object: input.proposed_object_description ?? null,
    },
  });

  // 4. Ground plane (SG-3) — depends on decoded depth frames.
  const depthFrames = await decodeDepthFrames(depth.depthAssetUrl).catch(
    () => [] as DepthFrame[],
  );
  const groundPlane = deriveGroundPlane(depthFrames, {
    fallbackHeight: deps.fallback_frame_height ?? FALLBACK_FRAME_HEIGHT,
  });

  await ctx?.emitStage("scene_graph", {
    message:
      groundPlane.source === "fitted"
        ? "Ground plane fitted from depth map."
        : "Depth decode unavailable — using fallback ground plane.",
    payload: {
      substage: "ground_plane_done",
      source: groundPlane.source,
      samples: depthFrames.length,
    },
  });

  // 5. Persist to scene_graphs (DB-4).
  const row = await saveSceneGraph({
    video_id: input.video_id,
    depth_map_url: depth.depthAssetUrl,
    camera_json: reasoning.reasoning.camera as unknown as Json,
    lighting_json: reasoning.reasoning.lighting as unknown as Json,
    recommended_placement_json:
      reasoning.reasoning.recommended_placement as unknown as Json,
    ground_plane_json: groundPlane as unknown as Json,
  });

  await ctx?.emitStage("scene_graph", {
    message: "Scene graph persisted.",
    payload: {
      substage: "persisted",
      scene_graph_id: row.id,
    },
  });

  return {
    scene_graph_id: row.id,
    depth_map_url: depth.depthAssetUrl,
    camera: reasoning.reasoning.camera,
    ground_plane: groundPlane,
    lighting: reasoning.reasoning.lighting,
    recommended_placement: reasoning.reasoning.recommended_placement,
    model_versions: {
      depth: depth.modelRef,
      scene_reasoning: reasoning.model,
    },
  };
}

// ----- dispatcher adapter ------------------------------------------------

export function makeExtractSceneGraphHandler(
  deps: ExtractSceneGraphDeps = {},
): HandlerFn {
  return async (args, ctx) => extractSceneGraph(args, deps, ctx);
}

// ----- helpers -----------------------------------------------------------

function deriveGroundPlane(
  frames: DepthFrame[],
  opts: { fallbackHeight: number },
): ExtractSceneGraphGroundPlane {
  if (frames.length === 0) {
    return fallbackGroundPlane(opts.fallbackHeight);
  }
  try {
    const fitted: GroundPlane = fitGroundPlane(frames);
    return {
      y_horizon_px: fitted.y_horizon_px,
      normal: fitted.normal,
      horizon_y_ratio: fitted.horizon_y_ratio,
      ground_depth_mean: fitted.ground_depth_mean,
      source: "fitted",
    };
  } catch {
    return fallbackGroundPlane(opts.fallbackHeight);
  }
}

function fallbackGroundPlane(height: number): ExtractSceneGraphGroundPlane {
  return {
    y_horizon_px: Math.round(height * 0.5),
    normal: [0, 1, 0],
    horizon_y_ratio: 0.5,
    ground_depth_mean: 0,
    source: "fallback",
  };
}

function sampledKeyframeToDataUri(f: SampledKeyframe): string {
  return `data:image/png;base64,${f.png.toString("base64")}`;
}

async function defaultSampleFrames(
  videoUrl: string,
  n: number,
): Promise<SampledKeyframe[]> {
  try {
    return await sampleKeyframes(videoUrl, { n });
  } catch (err) {
    if (err instanceof IntelError) {
      // re-surface as a scene-graph error so error_modes align with PRD §E.5.
      throw new SceneGraphError("depth_api_failed", err.message, err);
    }
    throw err;
  }
}

async function defaultDecodeDepthFrames(): Promise<DepthFrame[]> {
  // Prototype: no raw-depth decoder wired. SG-4 falls back to a neutral
  // ground plane. The live RUN_LIVE path and KARD-10/11 will swap in a real
  // decoder (ffmpeg + PNG luminance) once depth-driven conditioning is
  // exercised end-to-end.
  return [];
}
