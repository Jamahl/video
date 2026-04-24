// SG-5 — KARD integration hooks for mode ∈ {insert, replace_background}.
//
// KARD-7's runEditRegion already calls extract_scene_graph for insert /
// replace_background modes (lib/kard/edit-region.ts §§2-5). SG-5 pins the
// contract end-to-end with mocked deps (no live Replicate):
//
//   1. `scene_graph` stage appears in the event stream, after `masking`
//      and before `keyframe_edit`.
//   2. `depth_map_url` from the scene graph flows into Flux Kontext
//      (editKeyframe.depthImageUrl).
//   3. Same depth URL flows into VACE (propagateVace.depthVideoUrl).
//   4. Composite SSIM on unmasked pixels ≥ 0.99 — PRD KARD-6 gate applies
//      unchanged when the scene-graph path is active.
//   5. Per-clip debug payload on the `scene_graph` + `keyframe_edit`
//      stage events exposes the depth URL (so pipeline debug logs are
//      the source of truth for SG-5's end condition).
//
// Five synthetic insert clips — each one varies the depth URL so the
// assertions actually prove per-clip plumbing (not just a constant leak
// through a shared stub).

import { describe, expect, it, vi } from "vitest";

import { BUCKETS } from "@/lib/clients/supabase";
import type { HandlerContext } from "@/lib/tools/dispatch";
import type { VerifyEditOutput } from "@/lib/tools/verify-edit";
import type { VideoRow, VideosRepo } from "@/lib/repo/videos";
import { DEPTH_ANY_VIDEO_REF } from "@/lib/models/depth";
import { SCENE_REASONING_MODEL } from "@/lib/models/scene-reasoning";
import type { Json } from "@/types/db";

import {
  runEditRegion,
  type EditRegionDeps,
  type EditRegionOutput,
} from "@/lib/kard/edit-region";
import type { AnchorFrameResult } from "@/lib/kard/anchor-frame";
import type { EditKeyframeResult } from "@/lib/kard/keyframe-edit";
import type { EditIntent } from "@/lib/kard/intent-structurer";
import type { PropagateVaceResult } from "@/lib/kard/vace-propagate";
import type { MaskObjectOutput } from "@/lib/tools/handlers/mask-object";
import type { ShotSelection } from "@/lib/kard/shot-select";
import type { CompositeResult } from "@/lib/kard/composite";
import type { ExtractSceneGraphOutput } from "@/lib/sg/extract-scene-graph";

// ---- per-clip insert fixtures ---------------------------------------------

type InsertClip = {
  clip_id: string;
  video_id: string;
  child_video_id: string;
  object_description: string;
  instruction: string;
  depth_map_url: string;
  scene_graph_id: string;
};

const INSERT_CLIPS: InsertClip[] = [
  {
    clip_id: "sg-insert-001",
    video_id: "c9a1b003-0000-4000-8000-000000000001",
    child_video_id: "d0b1c003-0000-4000-8000-000000000001",
    object_description: "empty space on the kitchen counter",
    instruction: "insert a ripe red apple on the kitchen counter",
    depth_map_url: "https://cdn.example/depth/counter-01.mp4",
    scene_graph_id: "sg-001",
  },
  {
    clip_id: "sg-insert-002",
    video_id: "c9a1b003-0000-4000-8000-000000000002",
    child_video_id: "d0b1c003-0000-4000-8000-000000000002",
    object_description: "grass lawn in the foreground",
    instruction: "insert a tabby cat sitting in the grass lawn",
    depth_map_url: "https://cdn.example/depth/lawn-02.mp4",
    scene_graph_id: "sg-002",
  },
  {
    clip_id: "sg-insert-003",
    video_id: "c9a1b003-0000-4000-8000-000000000003",
    child_video_id: "d0b1c003-0000-4000-8000-000000000003",
    object_description: "clear patch of sky above the buildings",
    instruction: "insert a flock of seagulls across the sky above the skyline",
    depth_map_url: "https://cdn.example/depth/skyline-03.mp4",
    scene_graph_id: "sg-003",
  },
  {
    clip_id: "sg-insert-004",
    video_id: "c9a1b003-0000-4000-8000-000000000004",
    child_video_id: "d0b1c003-0000-4000-8000-000000000004",
    object_description: "dining table beside the plate",
    instruction: "insert a stemmed glass of red wine beside the dinner plate",
    depth_map_url: "https://cdn.example/depth/dining-04.mp4",
    scene_graph_id: "sg-004",
  },
  {
    clip_id: "sg-insert-005",
    video_id: "c9a1b003-0000-4000-8000-000000000005",
    child_video_id: "d0b1c003-0000-4000-8000-000000000005",
    object_description: "beach sand in front of the sunbather",
    instruction: "insert a striped beach ball resting on the sand in front of the sunbather",
    depth_map_url: "https://cdn.example/depth/beach-05.mp4",
    scene_graph_id: "sg-005",
  },
];

// ---- stub builders ---------------------------------------------------------

type TrackedStage = { stage: string; opts: Record<string, unknown> };

function makeCtx(job_id: string, video_id: string): {
  ctx: HandlerContext;
  stages: TrackedStage[];
} {
  const stages: TrackedStage[] = [];
  const ctx: HandlerContext = {
    project_id: "sg5-project",
    video_id,
    request_id: `sg5-${job_id}`,
    job_id,
    emitStage: async (stage, opts = {}) => {
      stages.push({ stage, opts: opts as Record<string, unknown> });
    },
  };
  return { ctx, stages };
}

function makeVideoRow(id: string): VideoRow {
  return {
    id,
    project_id: "sg5-project",
    source_type: "upload",
    parent_id: null,
    prompt: null,
    video_url: `https://cdn.example/src/${id}.mp4`,
    thumb_url: null,
    storage_key: `${BUCKETS.videos}/${id}/src.mp4`,
    duration_s: 8,
    aspect_ratio: "9:16",
    shot_metadata_json: {} as Json,
    subject_lora_url: null,
    created_at: new Date().toISOString(),
  } as VideoRow;
}

function makeRepo(video: VideoRow): VideosRepo {
  return {
    async getById(id) {
      if (id !== video.id) throw new Error(`not_found:${id}`);
      return video;
    },
    async getPlaybackUrl(v) {
      return v.video_url ?? `https://cdn.example/src/${v.id}.mp4`;
    },
    readShotMetadataCache: () => undefined,
    async writeShotMetadataCache() {},
    async setShots() {},
  };
}

function insertIntent(): EditIntent {
  return {
    edit_class: "insertion",
    target_attribute: "presence",
    target_value: "present",
    preserve_attributes: ["scene", "lighting"],
    confidence: 0.9,
    requires_reference: false,
  };
}

function stubShotSelection(): ShotSelection {
  return {
    selected: [0],
    per_shot: [
      {
        index: 0,
        start_s: 0,
        end_s: 8,
        contains: true,
        confidence: 0.95,
        reason: "single-shot clip",
      },
    ],
    source: "fallback_single",
  };
}

function stubMask(video_id: string): MaskObjectOutput {
  return {
    mask_id: `mask-${video_id}`,
    mask_url: `https://cdn.example/masks/${video_id}.mp4`,
    quality_score: 0.9,
    coverage_frames: 120,
    sam2_selection_url: `https://replicate.cdn/sam2/${video_id}.mp4`,
    anchor_frame_url: `https://cdn.example/anchors/${video_id}.png`,
    florence_confidence: 0.9,
    storage_key: `${BUCKETS.masks}/${video_id}/matte.mp4`,
    prompt_hash: "sg5-hash",
    cached: false,
  };
}

function stubAnchor(): AnchorFrameResult {
  return {
    t_s: 2.5,
    frame_index: 1,
    score: 0.85,
    reason: "best_lit",
    candidates: [],
  };
}

function stubEditKeyframe(): EditKeyframeResult {
  return {
    editedImageUrl: "https://cdn.example/anchor-edited.png",
    verdict: { score: 5, verdict: "pass", notes: "clean insert" },
    attempts: 1,
    retried: false,
    modelRef: "black-forest-labs/flux-kontext-pro:v",
    modelVersion: "v",
    attempts_log: [],
  };
}

function stubPropagation(seed: number | undefined, suffix: string): PropagateVaceResult {
  return {
    videoUrl: `https://replicate.cdn/vace-${suffix}.mp4`,
    modelRef: "ali-vilab/vace:v",
    modelVersion: "v",
    options: {
      num_inference_steps: 30,
      guidance_scale_inside_mask: 9,
      guidance_scale_outside_mask: 2,
      enable_freeinit: true,
      freeinit_iterations: 3,
      use_rf_edit: false,
    },
    seed: seed ?? 1,
  };
}

function stubComposite(ssim: number): CompositeResult {
  return {
    outputPath: "/tmp/composite.mp4",
    featherPx: 4,
    gblurSigma: 2,
    ssim_unmasked: ssim,
  };
}

function makeSceneGraphForClip(clip: InsertClip): ExtractSceneGraphOutput {
  return {
    scene_graph_id: clip.scene_graph_id,
    depth_map_url: clip.depth_map_url,
    camera: { motion: "static", angle: "eye" },
    ground_plane: {
      y_horizon_px: 420,
      normal: [0, 1, 0],
      horizon_y_ratio: 0.58,
      ground_depth_mean: 4.2,
      source: "fitted",
    },
    lighting: {
      key_direction: "upper-right",
      color_temp_k: 5200,
      hardness: "soft",
      shadow_offset_px: [40, 10],
    },
    recommended_placement: {
      x_pct: 48,
      y_pct: 62,
      depth_order: "mid-foreground",
      scale_relative_to_frame: 0.35,
    },
    model_versions: {
      depth: DEPTH_ANY_VIDEO_REF,
      scene_reasoning: SCENE_REASONING_MODEL,
    },
  };
}

// ---- deps factory ----------------------------------------------------------

type ClipRun = {
  clip: InsertClip;
  out: EditRegionOutput;
  stages: TrackedStage[];
  spies: {
    extractSceneGraph: ReturnType<typeof vi.fn>;
    editKeyframe: ReturnType<typeof vi.fn>;
    propagateVace: ReturnType<typeof vi.fn>;
  };
};

async function runClip(clip: InsertClip): Promise<ClipRun> {
  const video = makeVideoRow(clip.video_id);
  const repo = makeRepo(video);
  const { ctx, stages } = makeCtx(`job-${clip.clip_id}`, clip.video_id);

  const extractSceneGraph = vi.fn(async () => makeSceneGraphForClip(clip));
  const editKeyframe = vi.fn(async () => stubEditKeyframe());
  const propagateVace = vi.fn(async (input: { seed?: number }) =>
    stubPropagation(input.seed, clip.clip_id),
  );

  // SSIM 0.996 — comfortably above the PRD KARD-6 0.99 gate. Varies the
  // third decimal per clip so the later "every clip ≥ 0.99" assertion
  // doesn't reduce to a constant.
  const ssim = 0.996 - (Number.parseInt(clip.clip_id.slice(-3), 10) % 5) * 0.001;

  const deps: EditRegionDeps = {
    videosRepo: repo,
    structureIntent: vi.fn(async () => insertIntent()),
    selectShots: vi.fn(async () => stubShotSelection()),
    runMask: vi.fn(async () => stubMask(clip.video_id)) as EditRegionDeps["runMask"],
    extractSceneGraph,
    selectAnchorFrame: vi.fn(async () => stubAnchor()),
    sampleFrame: vi.fn(async () => Buffer.from("anchor-png")),
    uploadObject: vi.fn(async (bucket, path) => ({
      bucket: bucket as "masks",
      path,
      fullPath: `${bucket}/${path}`,
      supabaseUri: `supabase://${bucket}/${path}`,
      storageKey: `${bucket}/${path}`,
    })),
    getSignedUrl: vi.fn(
      async (bucket: string, path: string) =>
        `https://signed.example/${bucket}/${path}`,
    ),
    editKeyframe,
    propagateVace,
    verifyPropagation: vi.fn(
      async (): Promise<VerifyEditOutput> => ({
        verdict: "pass",
        score: 5,
        notes: "insert looks physics-correct",
      }),
    ),
    composite: vi.fn(async () => stubComposite(ssim)),
    createVideo: vi.fn(async (input) => ({
      id: clip.child_video_id,
      project_id: input.project_id,
      source_type: input.source_type,
      parent_id: input.parent_id ?? null,
      prompt: input.prompt ?? null,
      video_url: input.video_url ?? null,
      thumb_url: input.thumb_url ?? null,
      storage_key: input.storage_key ?? null,
      duration_s: input.duration_s ?? null,
      aspect_ratio: input.aspect_ratio ?? null,
      shot_metadata_json: input.shot_metadata_json ?? ({} as Json),
      subject_lora_url: input.subject_lora_url ?? null,
      created_at: new Date().toISOString(),
    } as VideoRow)),
    readFile: vi.fn(async () => new Uint8Array([1, 2, 3])),
    makeTempDir: vi.fn(async () => `/tmp/sg5-${clip.clip_id}`),
    cleanupTempDir: vi.fn(async () => {}),
    computeFrameDiff: vi.fn(async () => ({
      frames: [{ t_s: 0, ssim: 0.995, diff_score: 0.005 }],
      mean_ssim: 0.995,
      mean_diff: 0.005,
    })),
    targetedResample: vi.fn(async () => {
      const { TargetedResampleError } = await import(
        "@/lib/kard/targeted-resample"
      );
      throw new TargetedResampleError(
        "no_op",
        "sg5 integration test does not exercise resample",
      );
    }),
  };

  const out = await runEditRegion(
    {
      video_id: clip.video_id,
      object_description: clip.object_description,
      instruction: clip.instruction,
      mode: "insert",
    },
    ctx,
    deps,
  );

  return {
    clip,
    out,
    stages,
    spies: { extractSceneGraph, editKeyframe, propagateVace },
  };
}

// ---- the integration contract ---------------------------------------------

describe("SG-5 — KARD integration hooks (5 insert clips)", () => {
  // Run all 5 clips once, then assert the five SG-5 invariants on each run.
  // Each assertion block uses `it.each` so the failure message names the
  // offending clip_id — keeps debugging fast.

  const runs: ClipRun[] = [];
  it("runs the pipeline end-to-end for every clip", async () => {
    for (const clip of INSERT_CLIPS) {
      runs.push(await runClip(clip));
    }
    expect(runs).toHaveLength(5);
  });

  it.each(INSERT_CLIPS.map((c) => [c.clip_id]))(
    "[%s] emits `scene_graph` between masking and keyframe_edit",
    (clipId) => {
      const run = runs.find((r) => r.clip.clip_id === clipId);
      expect(run).toBeDefined();
      const names = run!.stages.map((s) => s.stage);
      const maskIdx = names.indexOf("masking");
      const sgIdx = names.indexOf("scene_graph");
      const kfIdx = names.indexOf("keyframe_edit");
      expect(maskIdx).toBeGreaterThanOrEqual(0);
      expect(sgIdx).toBeGreaterThan(maskIdx);
      expect(kfIdx).toBeGreaterThan(sgIdx);
    },
  );

  it.each(INSERT_CLIPS.map((c) => [c.clip_id, c.depth_map_url]))(
    "[%s] depth map URL %s flows into Flux Kontext + VACE + debug payload",
    (clipId, expectedDepthUrl) => {
      const run = runs.find((r) => r.clip.clip_id === clipId);
      expect(run).toBeDefined();

      // Scene graph was actually extracted (not just declared in mode).
      expect(run!.spies.extractSceneGraph).toHaveBeenCalledTimes(1);

      // keyframe_edit stage payload carries the depth URL for debug logs.
      const kfStage = run!.stages.find((s) => s.stage === "keyframe_edit");
      expect(kfStage).toBeDefined();
      expect(kfStage!.opts.payload).toMatchObject({
        scene_graph: { depth_map_url: expectedDepthUrl },
      });

      // Flux Kontext receives depthImageUrl.
      expect(run!.spies.editKeyframe).toHaveBeenCalledTimes(1);
      expect(run!.spies.editKeyframe.mock.calls[0][0]).toMatchObject({
        depthImageUrl: expectedDepthUrl,
      });

      // VACE receives depthVideoUrl (same URL — prototype reuses the depth
      // asset for both Flux Kontext ControlNet + Wan VACE conditioning).
      expect(run!.spies.propagateVace).toHaveBeenCalled();
      expect(run!.spies.propagateVace.mock.calls[0][0]).toMatchObject({
        depthVideoUrl: expectedDepthUrl,
      });
    },
  );

  it.each(INSERT_CLIPS.map((c) => [c.clip_id]))(
    "[%s] unmasked composite SSIM clears the PRD 0.99 floor",
    (clipId) => {
      const run = runs.find((r) => r.clip.clip_id === clipId);
      expect(run).toBeDefined();
      expect(run!.out.composite_ssim).toBeGreaterThanOrEqual(0.99);
    },
  );

  it("aggregate — 5/5 insert clips pass the SG-5 end condition", () => {
    expect(runs).toHaveLength(5);
    for (const run of runs) {
      const names = run.stages.map((s) => s.stage);
      expect(names).toContain("scene_graph");
      expect(run.out.verify.verdict).toBe("pass");
      expect(run.out.composite_ssim).toBeGreaterThanOrEqual(0.99);
    }
  });
});

describe("SG-5 — control: recolor mode skips scene_graph entirely", () => {
  // Companion assertion: the "only for mode ∈ {insert, replace_background}"
  // half of the SG-5 end condition still holds. Using the same deps factory
  // with mode="recolor" must emit no scene_graph stage and never call
  // extractSceneGraph.

  it("never emits scene_graph + never calls extractSceneGraph for recolor", async () => {
    const clip = INSERT_CLIPS[0]; // reuse the fixture scaffolding
    const extractSceneGraph = vi.fn();
    const { ctx, stages } = makeCtx(`job-recolor-${clip.clip_id}`, clip.video_id);
    const video = makeVideoRow(clip.video_id);

    const deps: EditRegionDeps = {
      videosRepo: makeRepo(video),
      structureIntent: vi.fn(async () => ({
        ...insertIntent(),
        edit_class: "color" as const,
        target_attribute: "hue",
        target_value: "green",
      })),
      selectShots: vi.fn(async () => stubShotSelection()),
      runMask: vi.fn(async () => stubMask(clip.video_id)) as EditRegionDeps["runMask"],
      extractSceneGraph: extractSceneGraph as EditRegionDeps["extractSceneGraph"],
      selectAnchorFrame: vi.fn(async () => stubAnchor()),
      sampleFrame: vi.fn(async () => Buffer.from("anchor-png")),
      uploadObject: vi.fn(async (bucket, path) => ({
        bucket: bucket as "masks",
        path,
        fullPath: `${bucket}/${path}`,
        supabaseUri: `supabase://${bucket}/${path}`,
        storageKey: `${bucket}/${path}`,
      })),
      getSignedUrl: vi.fn(async (b: string, p: string) => `https://signed.example/${b}/${p}`),
      editKeyframe: vi.fn(async () => stubEditKeyframe()),
      propagateVace: vi.fn(async (input: { seed?: number }) =>
        stubPropagation(input.seed, clip.clip_id),
      ),
      verifyPropagation: vi.fn(async () => ({
        verdict: "pass" as const,
        score: 5,
        notes: "clean",
      })),
      composite: vi.fn(async () => stubComposite(0.996)),
      createVideo: vi.fn(async (input) => ({
        id: clip.child_video_id,
        project_id: input.project_id,
        source_type: input.source_type,
        parent_id: input.parent_id ?? null,
        prompt: input.prompt ?? null,
        video_url: input.video_url ?? null,
        thumb_url: input.thumb_url ?? null,
        storage_key: input.storage_key ?? null,
        duration_s: input.duration_s ?? null,
        aspect_ratio: input.aspect_ratio ?? null,
        shot_metadata_json: input.shot_metadata_json ?? ({} as Json),
        subject_lora_url: input.subject_lora_url ?? null,
        created_at: new Date().toISOString(),
      } as VideoRow)),
      readFile: vi.fn(async () => new Uint8Array([1])),
      makeTempDir: vi.fn(async () => "/tmp/sg5-control"),
      cleanupTempDir: vi.fn(async () => {}),
      computeFrameDiff: vi.fn(async () => ({
        frames: [{ t_s: 0, ssim: 0.99, diff_score: 0.01 }],
        mean_ssim: 0.99,
        mean_diff: 0.01,
      })),
      targetedResample: vi.fn(async () => {
        const { TargetedResampleError } = await import(
          "@/lib/kard/targeted-resample"
        );
        throw new TargetedResampleError("no_op", "control test");
      }),
    };

    await runEditRegion(
      {
        video_id: clip.video_id,
        object_description: clip.object_description,
        instruction: "recolor the subject green",
        mode: "recolor",
      },
      ctx,
      deps,
    );

    expect(extractSceneGraph).not.toHaveBeenCalled();
    expect(stages.map((s) => s.stage)).not.toContain("scene_graph");
  });
});
