import { describe, expect, it, vi } from "vitest";

import {
  SceneGraphError,
  extractSceneGraph,
  makeExtractSceneGraphHandler,
  type ExtractSceneGraphDeps,
} from "./extract-scene-graph";
import {
  DEPTH_ANY_VIDEO_REF,
  DEPTH_ANY_VIDEO_VERSION,
} from "@/lib/models/depth";
import { SCENE_REASONING_MODEL } from "@/lib/models/scene-reasoning";
import { BUCKETS } from "@/lib/clients/supabase";
import type { DepthFrame } from "@/lib/sg/ground-plane";
import type { HandlerContext } from "@/lib/tools/dispatch";
import type { SceneGraphRow } from "@/lib/repo/scene_graphs";
import type { SceneReasoningResult } from "@/lib/models/scene-reasoning";

// ----- fakes ------------------------------------------------------------

function fakeVideo() {
  return {
    id: "vid-1",
    project_id: "proj-1",
    source_type: "upload" as const,
    storage_key: `${BUCKETS.videos}/vid-1.mp4`,
    video_url: "https://signed.example/vid-1.mp4",
    duration_s: 10,
    aspect_ratio: "9:16" as const,
  };
}

function fakeVideosRepo(overrides: Partial<ReturnType<typeof videosRepoImpl>> = {}) {
  return { ...videosRepoImpl(), ...overrides };
}

function videosRepoImpl() {
  return {
    getById: vi.fn(async () => fakeVideo() as never),
    getPlaybackUrl: vi.fn(async () => "https://signed.example/vid-1.mp4"),
    readShotMetadataCache: vi.fn(() => undefined),
    writeShotMetadataCache: vi.fn(async () => {}),
    setShots: vi.fn(async () => {}),
  };
}

function fakeDepthResult() {
  return {
    depthAssetUrl: "https://signed.example/depth.mp4",
    storageKey: `${BUCKETS.depth}/abc/depth.mp4`,
    path: "abc/depth.mp4",
    bucket: BUCKETS.depth,
    modelRef: DEPTH_ANY_VIDEO_REF,
    modelVersion: DEPTH_ANY_VIDEO_VERSION,
  } as const;
}

function fakeReasoningResult(): SceneReasoningResult {
  return {
    reasoning: {
      camera: { motion: "pan", angle: "eye" },
      lighting: {
        key_direction: "upper-right",
        color_temp_k: 5400,
        hardness: "soft",
        shadow_offset_px: [40, 10],
      },
      recommended_placement: {
        x_pct: 30,
        y_pct: 65,
        depth_order: "mid-foreground",
        scale_relative_to_frame: 0.4,
      },
    },
    model: SCENE_REASONING_MODEL,
    rawJson: "{}",
  };
}

function fakeFrames(n: number) {
  return Array.from({ length: n }, (_, i) => ({
    index: i,
    t_s: i,
    png: Buffer.from([0x89, 0x50, 0x4e, 0x47, i]),
  }));
}

function makeHandlerCtx(): HandlerContext & { stages: Array<{ stage: string; msg: unknown }> } {
  const stages: Array<{ stage: string; msg: unknown }> = [];
  return {
    project_id: "proj-1",
    video_id: "vid-1",
    request_id: "req-1",
    job_id: "job-1",
    stages,
    emitStage: vi.fn(async (stage, opts) => {
      stages.push({ stage, msg: opts });
    }),
  };
}

function makeSceneGraphRow(): SceneGraphRow {
  return {
    id: "sg-1",
    video_id: "vid-1",
    depth_map_url: "https://signed.example/depth.mp4",
    camera_json: {},
    ground_plane_json: {},
    lighting_json: {},
    recommended_placement_json: {},
    created_at: new Date().toISOString(),
  };
}

function makeDeps(overrides: Partial<ExtractSceneGraphDeps> = {}): ExtractSceneGraphDeps {
  return {
    videos: fakeVideosRepo(),
    runDepth: vi.fn(async () => fakeDepthResult()),
    runReasoning: vi.fn(async () => fakeReasoningResult()),
    sampleFrames: vi.fn(async (_u, n) => fakeFrames(n)),
    decodeDepthFrames: vi.fn(async () => [] as DepthFrame[]),
    createSceneGraph: vi.fn(async () => makeSceneGraphRow()),
    n_frames: 4,
    ...overrides,
  };
}

// ----- tests ------------------------------------------------------------

describe("extractSceneGraph", () => {
  it("runs depth + reasoning + ground plane and persists a scene_graphs row", async () => {
    const deps = makeDeps();
    const ctx = makeHandlerCtx();

    const res = await extractSceneGraph(
      { video_id: "vid-1", proposed_object_description: "t-rex" },
      deps,
      ctx,
    );

    expect(deps.videos!.getById).toHaveBeenCalledWith("vid-1");
    expect(deps.runDepth).toHaveBeenCalledWith({
      videoUrl: "https://signed.example/vid-1.mp4",
    });
    expect(deps.runReasoning).toHaveBeenCalledTimes(1);
    const reasoningCall = (deps.runReasoning as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(reasoningCall.proposedObject).toBe("t-rex");
    expect(reasoningCall.frameUrls).toHaveLength(4);
    for (const u of reasoningCall.frameUrls) {
      expect(u.startsWith("data:image/png;base64,")).toBe(true);
    }

    expect(res.scene_graph_id).toBe("sg-1");
    expect(res.depth_map_url).toBe("https://signed.example/depth.mp4");
    expect(res.camera.motion).toBe("pan");
    expect(res.lighting.color_temp_k).toBe(5400);
    expect(res.recommended_placement.x_pct).toBe(30);
    expect(res.model_versions.depth).toBe(DEPTH_ANY_VIDEO_REF);
    expect(res.model_versions.scene_reasoning).toBe(SCENE_REASONING_MODEL);

    // Ground plane fell back because decodeDepthFrames returned [].
    expect(res.ground_plane.source).toBe("fallback");
    expect(res.ground_plane.normal).toEqual([0, 1, 0]);

    // Every stage was announced — silent-stage contract holds.
    expect(ctx.stages.length).toBeGreaterThanOrEqual(4);
    expect(ctx.stages.every((s) => s.stage === "scene_graph")).toBe(true);
  });

  it("fits a real ground plane when decodeDepthFrames returns depth data", async () => {
    const deps = makeDeps({
      decodeDepthFrames: vi.fn(async () => syntheticDepthFrames()),
    });

    const res = await extractSceneGraph(
      { video_id: "vid-1" },
      deps,
      makeHandlerCtx(),
    );

    expect(res.ground_plane.source).toBe("fitted");
    expect(res.ground_plane.horizon_y_ratio).toBeGreaterThan(0);
    expect(res.ground_plane.horizon_y_ratio).toBeLessThanOrEqual(1);
    // Normal is unit length.
    const mag = Math.hypot(...res.ground_plane.normal);
    expect(mag).toBeCloseTo(1, 6);
  });

  it("persists exactly the payload that the PRD §5 ground_plane shape requires", async () => {
    const persisted: Array<Record<string, unknown>> = [];
    const deps = makeDeps({
      createSceneGraph: vi.fn(async (input) => {
        persisted.push(input as unknown as Record<string, unknown>);
        return makeSceneGraphRow();
      }),
    });

    await extractSceneGraph({ video_id: "vid-1" }, deps, makeHandlerCtx());

    expect(persisted).toHaveLength(1);
    const row = persisted[0];
    expect(row.video_id).toBe("vid-1");
    expect(row.depth_map_url).toBe("https://signed.example/depth.mp4");
    const ground = row.ground_plane_json as Record<string, unknown>;
    expect(ground).toMatchObject({
      y_horizon_px: expect.any(Number),
      normal: expect.any(Array),
      source: "fallback",
    });
  });

  it("wraps depth failures as SceneGraphError('depth_api_failed')", async () => {
    const deps = makeDeps({
      runDepth: vi.fn(async () => {
        throw new Error("replicate 500");
      }),
    });
    const err = await extractSceneGraph(
      { video_id: "vid-1" },
      deps,
      makeHandlerCtx(),
    ).catch((e) => e);
    expect(err).toBeInstanceOf(SceneGraphError);
    expect(err.code).toBe("depth_api_failed");
  });

  it("wraps reasoning failures as SceneGraphError('vision_api_failed')", async () => {
    const deps = makeDeps({
      runReasoning: vi.fn(async () => {
        throw new Error("openai 500");
      }),
    });
    const err = await extractSceneGraph(
      { video_id: "vid-1" },
      deps,
      makeHandlerCtx(),
    ).catch((e) => e);
    expect(err).toBeInstanceOf(SceneGraphError);
    expect(err.code).toBe("vision_api_failed");
  });

  it("wraps video repo failures as SceneGraphError('video_not_found')", async () => {
    const repo = fakeVideosRepo();
    repo.getById = vi.fn(async () => {
      throw new Error("no such video");
    });
    const deps = makeDeps({ videos: repo });
    const err = await extractSceneGraph(
      { video_id: "vid-missing" },
      deps,
      makeHandlerCtx(),
    ).catch((e) => e);
    expect(err).toBeInstanceOf(SceneGraphError);
    expect(err.code).toBe("video_not_found");
  });

  it("rejects invalid input via the frozen zod schema", async () => {
    await expect(
      extractSceneGraph({}, makeDeps(), makeHandlerCtx()),
    ).rejects.toThrow();
  });
});

describe("makeExtractSceneGraphHandler", () => {
  it("returns a HandlerFn that plugs into the dispatcher", async () => {
    const deps = makeDeps();
    const handler = makeExtractSceneGraphHandler(deps);
    const ctx = makeHandlerCtx();

    const res = (await handler(
      { video_id: "vid-1", proposed_object_description: "lamp" },
      ctx,
    )) as { scene_graph_id: string };

    expect(res.scene_graph_id).toBe("sg-1");
    expect((ctx.emitStage as ReturnType<typeof vi.fn>).mock.calls.length).toBeGreaterThan(0);
  });
});

// ----- helpers ----------------------------------------------------------

function syntheticDepthFrames(): DepthFrame[] {
  const width = 80;
  const height = 60;
  const data = new Float32Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      data[y * width + x] = 1 + 0.5 * y;
    }
  }
  return [{ width, height, data }];
}
