import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BUCKETS } from "@/lib/clients/supabase";
import type { HandlerContext } from "@/lib/tools/dispatch";
import type { VerifyEditOutput } from "@/lib/tools/verify-edit";
import type { VideoRow, VideosRepo } from "@/lib/repo/videos";
import { DEPTH_ANY_VIDEO_REF } from "@/lib/models/depth";
import { SCENE_REASONING_MODEL } from "@/lib/models/scene-reasoning";
import type { ExtractSceneGraphOutput } from "@/lib/sg/extract-scene-graph";
import type { Json } from "@/types/db";

import {
  EditRegionError,
  editRegionLongHandler,
  runEditRegion,
  type EditRegionDeps,
  type EditRegionOutput,
} from "./edit-region";
import type { AnchorFrameResult } from "./anchor-frame";
import type { EditKeyframeResult } from "./keyframe-edit";
import type { EditIntent } from "./intent-structurer";
import {
  KARD_VACE_DEFAULTS,
  type PropagateVaceResult,
} from "./vace-propagate";
import { KARD_FLAGS_DEFAULT } from "./flags";
import { vaceOptionsFromFlags } from "./edit-region";
import type { MaskObjectOutput } from "@/lib/tools/handlers/mask-object";
import type { ShotSelection } from "./shot-select";
import type { CompositeResult } from "./composite";

const PROJECT_ID = "project-1";
const JOB_ID = "job-1";
const REQUEST_ID = "req-1";
const VIDEO_ID = "99999999-1111-2222-3333-444444444444";
const CHILD_VIDEO_ID = "aaaaaaaa-1111-2222-3333-444444444444";

// ----- context + row factories ----------------------------------------------

type TrackedStage = { stage: string; opts: Record<string, unknown> };

function makeCtx(): { ctx: HandlerContext; stages: TrackedStage[] } {
  const stages: TrackedStage[] = [];
  const ctx: HandlerContext = {
    project_id: PROJECT_ID,
    video_id: VIDEO_ID,
    request_id: REQUEST_ID,
    job_id: JOB_ID,
    emitStage: async (stage, opts = {}) => {
      stages.push({ stage, opts: opts as Record<string, unknown> });
    },
  };
  return { ctx, stages };
}

function makeVideoRow(overrides: Partial<VideoRow> = {}): VideoRow {
  return {
    id: VIDEO_ID,
    project_id: PROJECT_ID,
    source_type: "upload",
    parent_id: null,
    prompt: null,
    video_url: "https://cdn/src.mp4",
    thumb_url: null,
    storage_key: `${BUCKETS.videos}/${VIDEO_ID}/src.mp4`,
    duration_s: 8,
    aspect_ratio: "9:16",
    shot_metadata_json: {} as Json,
    subject_lora_url: null,
    created_at: new Date().toISOString(),
    ...overrides,
  } as VideoRow;
}

function makeRepo(video: VideoRow): VideosRepo {
  return {
    async getById(id) {
      if (id !== video.id) throw new Error(`not_found:${id}`);
      return video;
    },
    async getPlaybackUrl(v) {
      return v.video_url ?? "https://cdn/src.mp4";
    },
    readShotMetadataCache: () => undefined,
    async writeShotMetadataCache() {},
    async setShots() {},
  };
}

// ----- stub builders --------------------------------------------------------

function stubIntent(edit_class: EditIntent["edit_class"] = "color"): EditIntent {
  return {
    edit_class,
    target_attribute: "hue",
    target_value: "green",
    preserve_attributes: ["fabric"],
    confidence: 0.9,
    requires_reference: false,
  };
}

function stubShotSelection(): ShotSelection {
  return {
    selected: [1],
    per_shot: [
      {
        index: 0,
        start_s: 0,
        end_s: 3,
        contains: false,
        confidence: 0.1,
        reason: "no",
      },
      {
        index: 1,
        start_s: 3,
        end_s: 6,
        contains: true,
        confidence: 0.95,
        reason: "yes",
      },
    ],
    source: "scene_detect",
  };
}

function stubMask(): MaskObjectOutput {
  return {
    mask_id: "mask-1",
    mask_url: "https://cdn/mask.mp4",
    quality_score: 0.9,
    coverage_frames: 120,
    sam2_selection_url: "https://replicate.cdn/sam2.mp4",
    anchor_frame_url: "https://cdn/mask-anchor.png",
    florence_confidence: 0.9,
    storage_key: `${BUCKETS.masks}/${VIDEO_ID}/matte.mp4`,
    prompt_hash: "hash-x",
    cached: false,
  };
}

function stubAnchor(): AnchorFrameResult {
  return {
    t_s: 3.5,
    frame_index: 2,
    score: 0.85,
    reason: "best_lit",
    candidates: [],
  };
}

function stubEditKeyframe(): EditKeyframeResult {
  return {
    editedImageUrl: "https://cdn/anchor-edited.png",
    verdict: { score: 5, verdict: "pass", notes: "clean" },
    attempts: 1,
    retried: false,
    modelRef: "black-forest-labs/flux-kontext-pro:v",
    modelVersion: "v",
    attempts_log: [],
  };
}

function stubPropagation(seed = 1): PropagateVaceResult {
  return {
    videoUrl: `https://replicate.cdn/vace-${seed}.mp4`,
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
    seed,
  };
}

function stubComposite(ssim = 0.996): CompositeResult {
  return {
    outputPath: "/tmp/composite.mp4",
    featherPx: 4,
    gblurSigma: 2,
    ssim_unmasked: ssim,
  };
}

function stubSceneGraph(): ExtractSceneGraphOutput {
  return {
    scene_graph_id: "sg-1",
    depth_map_url: "https://cdn/depth.mp4",
    camera: { motion: "static", angle: "eye" },
    ground_plane: {
      y_horizon_px: 400,
      normal: [0, 1, 0],
      horizon_y_ratio: 0.5,
      ground_depth_mean: 5,
      source: "fitted",
    },
    lighting: {
      key_direction: "upper-right",
      color_temp_k: 5000,
      hardness: "soft",
      shadow_offset_px: [40, 10],
    },
    recommended_placement: {
      x_pct: 30,
      y_pct: 65,
      depth_order: "mid-foreground",
      scale_relative_to_frame: 0.4,
    },
    model_versions: {
      depth: DEPTH_ANY_VIDEO_REF,
      scene_reasoning: SCENE_REASONING_MODEL,
    },
  };
}

// Deps factory — overrides flow through; defaults stub every moving part.
function makeDeps(overrides: Partial<EditRegionDeps> = {}): EditRegionDeps {
  const video = makeVideoRow();
  const videosRepo = overrides.videosRepo ?? makeRepo(video);

  const base: EditRegionDeps = {
    videosRepo,
    structureIntent: vi.fn(async () => stubIntent()),
    selectShots: vi.fn(async () => stubShotSelection()),
    runMask: vi.fn(async () => stubMask()) as EditRegionDeps["runMask"],
    extractSceneGraph: vi.fn(async () => stubSceneGraph()),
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
    editKeyframe: vi.fn(async () => stubEditKeyframe()),
    propagateVace: vi.fn(async (input) => stubPropagation(input.seed)),
    verifyPropagation: vi.fn(
      async (): Promise<VerifyEditOutput> => ({
        verdict: "pass",
        score: 5,
        notes: "clean",
      }),
    ),
    composite: vi.fn(async () => stubComposite()),
    createVideo: vi.fn(async (input) => ({
      id: CHILD_VIDEO_ID,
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
    makeTempDir: vi.fn(async () => "/tmp/kard-test"),
    cleanupTempDir: vi.fn(async () => {}),
    // Default stubs for KARD-8 targeted resample — tests that exercise
    // the retry path and want reseed behaviour get a "no_op" here; tests
    // that want the resample path override these explicitly.
    computeFrameDiff: vi.fn(async () => ({
      frames: [{ t_s: 0, ssim: 0.99, diff_score: 0.01 }],
      mean_ssim: 0.99,
      mean_diff: 0.01,
    })),
    targetedResample: vi.fn(async () => {
      const { TargetedResampleError } = await import("./targeted-resample");
      throw new TargetedResampleError(
        "no_op",
        "default test stub declines resample",
      );
    }),
    // KARD-11 — default stub for the mask-inversion op. Only replace_background
    // calls it; other modes never invoke this.
    invertMaskVideo: vi.fn(async (input) => ({
      maskVideoUrl: `${input.maskVideoUrl}#inverted`,
      storageKey: `${BUCKETS.masks}/${input.video_id}/inverted/${input.job_id}.mp4`,
    })),
  };
  return { ...base, ...overrides };
}

const BASE_ARGS = {
  video_id: VIDEO_ID,
  object_description: "the red jacket",
  instruction: "make the jacket green, keep the fabric",
  mode: "recolor" as const,
};

describe("editRegionLongHandler", () => {
  it("exports the schema-registered name", () => {
    expect(editRegionLongHandler.name).toBe("edit_region");
  });
});

describe("runEditRegion — happy path (recolor)", () => {
  it("emits the full §E.2 stage sequence in order and returns the child video row", async () => {
    const { ctx, stages } = makeCtx();
    const deps = makeDeps();

    const out = (await runEditRegion(BASE_ARGS, ctx, deps)) as EditRegionOutput;

    const names = stages.map((s) => s.stage);
    expect(names).toEqual([
      "masking",
      "keyframe_edit",
      "propagating",
      "verifying",
      "compositing",
      "downloading",
    ]);

    expect(out.video_id).toBe(CHILD_VIDEO_ID);
    expect(out.parent_video_id).toBe(VIDEO_ID);
    expect(out.mode).toBe("recolor");
    expect(out.edit_class).toBe("color");
    expect(out.selected_shots).toEqual([1]);
    expect(out.mask_id).toBe("mask-1");
    expect(out.anchor.t_s).toBe(3.5);
    expect(out.attempts).toBe(1);
    expect(out.retried).toBe(false);
    expect(out.verify.verdict).toBe("pass");
    expect(out.verify.score).toBe(5);
    expect(out.composite_ssim).toBeCloseTo(0.996);
    expect(out.elapsed_ms).toBeGreaterThanOrEqual(0);
  });

  it("passes intent + shot-selection results into downstream calls", async () => {
    const { ctx } = makeCtx();
    const deps = makeDeps();
    await runEditRegion(BASE_ARGS, ctx, deps);

    expect(deps.structureIntent).toHaveBeenCalledWith({
      instruction: BASE_ARGS.instruction,
      object_description: BASE_ARGS.object_description,
      reference_image_url: undefined,
    });
    expect(deps.selectShots).toHaveBeenCalledWith({
      video_id: BASE_ARGS.video_id,
      object_description: BASE_ARGS.object_description,
      shots: undefined,
    });
  });

  it("uploads the sampled anchor frame to the masks bucket before Flux Kontext", async () => {
    const { ctx } = makeCtx();
    const deps = makeDeps();
    await runEditRegion(BASE_ARGS, ctx, deps);

    const uploadCalls = (deps.uploadObject as ReturnType<typeof vi.fn>).mock.calls;
    expect(uploadCalls[0][0]).toBe(BUCKETS.masks); // first upload = anchor
    expect(uploadCalls[0][1]).toContain("anchors/");
    expect(uploadCalls[0][3]).toMatchObject({ contentType: "image/png" });

    const flux = (deps.editKeyframe as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(flux.anchorImageUrl).toContain("anchors/");
    expect(flux.maskImageUrl).toBe("https://cdn/mask.mp4");
    expect(flux.instruction).toBe(BASE_ARGS.instruction);
  });

  it("primes VACE with the Flux-edited anchor + mask + instruction", async () => {
    const { ctx } = makeCtx();
    const deps = makeDeps();
    await runEditRegion(BASE_ARGS, ctx, deps);
    const call = (deps.propagateVace as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(call).toMatchObject({
      sourceVideoUrl: "https://cdn/src.mp4",
      maskVideoUrl: "https://cdn/mask.mp4",
      editedAnchorImageUrl: "https://cdn/anchor-edited.png",
      instruction: BASE_ARGS.instruction,
      seed: 1,
    });
  });

  it("feeds source/generated/mask URLs into the compositor", async () => {
    const { ctx } = makeCtx();
    const deps = makeDeps();
    await runEditRegion(BASE_ARGS, ctx, deps);
    const call = (deps.composite as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(call[0]).toEqual({
      sourceVideoUrl: "https://cdn/src.mp4",
      generatedVideoUrl: "https://replicate.cdn/vace-1.mp4",
      maskVideoUrl: "https://cdn/mask.mp4",
    });
  });

  it("creates a child video row parented to the source", async () => {
    const { ctx } = makeCtx();
    const deps = makeDeps();
    await runEditRegion(BASE_ARGS, ctx, deps);
    const create = (deps.createVideo as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(create).toMatchObject({
      project_id: PROJECT_ID,
      source_type: "derived",
      parent_id: VIDEO_ID,
      prompt: BASE_ARGS.instruction,
    });
  });

  it("always cleans up the temp dir, even on composite failure", async () => {
    const { ctx } = makeCtx();
    const cleanupTempDir = vi.fn(async () => {});
    const deps = makeDeps({
      cleanupTempDir,
      composite: vi.fn(async () => {
        throw new Error("ffmpeg died");
      }),
    });
    await expect(runEditRegion(BASE_ARGS, ctx, deps)).rejects.toMatchObject({
      name: "EditRegionError",
      code: "composite_failed",
    });
    expect(cleanupTempDir).toHaveBeenCalled();
  });
});

describe("runEditRegion — retry + best-of-2", () => {
  it("reseeds and verifies again when first verdict fails, picks the better attempt", async () => {
    const { ctx, stages } = makeCtx();
    const verifyPropagation = vi
      .fn<() => Promise<VerifyEditOutput>>()
      .mockResolvedValueOnce({ verdict: "fail", score: 2, notes: "drift" })
      .mockResolvedValueOnce({ verdict: "pass", score: 5, notes: "clean" });
    const propagateVace = vi.fn(async (input: { seed?: number }) =>
      stubPropagation(input.seed ?? 1),
    );
    const deps = makeDeps({ verifyPropagation, propagateVace });

    const out = (await runEditRegion(BASE_ARGS, ctx, deps)) as EditRegionOutput;
    expect(out.attempts).toBe(2);
    expect(out.retried).toBe(true);
    expect(out.verify.score).toBe(5);

    const seeds = propagateVace.mock.calls.map(
      (c) => (c[0] as { seed: number }).seed,
    );
    expect(seeds).toEqual([1, 101]); // baseSeed, baseSeed + 100

    const names = stages.map((s) => s.stage);
    expect(names).toEqual([
      "masking",
      "keyframe_edit",
      "propagating",
      "verifying",
      "retrying",
      "compositing",
      "downloading",
    ]);
  });

  it("keeps the first attempt when it scored higher than the retry", async () => {
    const { ctx } = makeCtx();
    const verifyPropagation = vi
      .fn<() => Promise<VerifyEditOutput>>()
      // first fails but scored 3 → retry → retry worse → keep first
      .mockResolvedValueOnce({ verdict: "fail", score: 3, notes: "partial" })
      .mockResolvedValueOnce({ verdict: "fail", score: 1, notes: "worse" });
    const deps = makeDeps({ verifyPropagation });
    // First score 3 < threshold 4, and retry doesn't beat → still fails.
    await expect(runEditRegion(BASE_ARGS, ctx, deps)).rejects.toMatchObject({
      code: "verification_failed_after_retry",
    });
  });

  it("throws verification_failed_after_retry when retry still fails", async () => {
    const { ctx, stages } = makeCtx();
    const verifyPropagation = vi
      .fn<() => Promise<VerifyEditOutput>>()
      .mockResolvedValueOnce({ verdict: "fail", score: 2, notes: "n1" })
      .mockResolvedValueOnce({ verdict: "fail", score: 2, notes: "n2" });
    const deps = makeDeps({ verifyPropagation });
    await expect(runEditRegion(BASE_ARGS, ctx, deps)).rejects.toMatchObject({
      name: "EditRegionError",
      code: "verification_failed_after_retry",
    });
    // compositing and downloading must NOT have emitted.
    const names = stages.map((s) => s.stage);
    expect(names).toContain("retrying");
    expect(names).not.toContain("compositing");
    expect(names).not.toContain("downloading");
  });
});

describe("runEditRegion — mode routing", () => {
  it("emits scene_graph stage and calls extractSceneGraph for insert mode", async () => {
    const { ctx, stages } = makeCtx();
    const deps = makeDeps();
    await runEditRegion(
      { ...BASE_ARGS, mode: "insert" },
      ctx,
      deps,
    );
    expect(deps.extractSceneGraph).toHaveBeenCalledTimes(1);
    const names = stages.map((s) => s.stage);
    expect(names.indexOf("scene_graph")).toBeGreaterThanOrEqual(0);
    expect(names.indexOf("scene_graph")).toBeLessThan(names.indexOf("keyframe_edit"));
  });

  it("emits scene_graph stage for replace_background mode", async () => {
    const { ctx, stages } = makeCtx();
    const deps = makeDeps();
    await runEditRegion(
      { ...BASE_ARGS, mode: "replace_background" },
      ctx,
      deps,
    );
    expect(deps.extractSceneGraph).toHaveBeenCalledTimes(1);
    expect(stages.map((s) => s.stage)).toContain("scene_graph");
  });

  it("skips scene_graph for recolor / swap / remove modes", async () => {
    for (const mode of ["recolor", "swap", "remove"] as const) {
      const { ctx, stages } = makeCtx();
      const deps = makeDeps();
      await runEditRegion({ ...BASE_ARGS, mode }, ctx, deps);
      expect(deps.extractSceneGraph).not.toHaveBeenCalled();
      expect(stages.map((s) => s.stage)).not.toContain("scene_graph");
    }
  });

  it("passes depth_map_url from the scene graph into Flux + VACE for insert", async () => {
    const { ctx } = makeCtx();
    const deps = makeDeps();
    await runEditRegion({ ...BASE_ARGS, mode: "insert" }, ctx, deps);
    const flux = (deps.editKeyframe as ReturnType<typeof vi.fn>).mock.calls[0][0];
    const vace = (deps.propagateVace as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(flux.depthImageUrl).toBe("https://cdn/depth.mp4");
    expect(vace.depthVideoUrl).toBe("https://cdn/depth.mp4");
  });
});

describe("runEditRegion — error mapping", () => {
  it("wraps mask failures as EditRegionError(mask_failed)", async () => {
    const { ctx } = makeCtx();
    const deps = makeDeps({
      runMask: vi.fn(async () => {
        throw new Error("object_not_found:red jacket");
      }) as EditRegionDeps["runMask"],
    });
    await expect(runEditRegion(BASE_ARGS, ctx, deps)).rejects.toMatchObject({
      name: "EditRegionError",
      code: "mask_failed",
    });
  });

  it("wraps Flux Kontext failures as keyframe_edit_failed", async () => {
    const { ctx } = makeCtx();
    const deps = makeDeps({
      editKeyframe: vi.fn(async () => {
        throw new Error("flux boom");
      }),
    });
    await expect(runEditRegion(BASE_ARGS, ctx, deps)).rejects.toMatchObject({
      code: "keyframe_edit_failed",
    });
  });

  it("wraps VACE failures as vace_failed", async () => {
    const { ctx } = makeCtx();
    const deps = makeDeps({
      propagateVace: vi.fn(async () => {
        throw new Error("vace down");
      }),
    });
    await expect(runEditRegion(BASE_ARGS, ctx, deps)).rejects.toMatchObject({
      code: "vace_failed",
    });
  });

  it("wraps scene graph failures as scene_graph_failed", async () => {
    const { ctx } = makeCtx();
    const deps = makeDeps({
      extractSceneGraph: vi.fn(async () => {
        throw new Error("depth api down");
      }),
    });
    await expect(
      runEditRegion({ ...BASE_ARGS, mode: "insert" }, ctx, deps),
    ).rejects.toMatchObject({ code: "scene_graph_failed" });
  });

  it("wraps composite failures as composite_failed", async () => {
    const { ctx } = makeCtx();
    const deps = makeDeps({
      composite: vi.fn(async () => {
        throw new Error("ssim too low");
      }),
    });
    await expect(runEditRegion(BASE_ARGS, ctx, deps)).rejects.toMatchObject({
      code: "composite_failed",
    });
  });

  it("wraps persistence failures as persist_failed", async () => {
    const { ctx } = makeCtx();
    // Make the SECOND uploadObject call fail (anchor upload succeeds,
    // composite upload fails) so the composite stage was actually run.
    let call = 0;
    const uploadObject = vi.fn(async (bucket, path) => {
      call += 1;
      if (call >= 2) throw new Error("storage full");
      return {
        bucket: bucket as "masks",
        path,
        fullPath: `${bucket}/${path}`,
        supabaseUri: `supabase://${bucket}/${path}`,
        storageKey: `${bucket}/${path}`,
      };
    });
    const deps = makeDeps({ uploadObject });
    await expect(runEditRegion(BASE_ARGS, ctx, deps)).rejects.toMatchObject({
      code: "persist_failed",
    });
  });
});

describe("runEditRegion — silent sub-ctx", () => {
  it("mask_object's emitStage is silenced — only parent stages appear", async () => {
    const { ctx, stages } = makeCtx();
    const runMask = vi.fn(async (_args: unknown, subCtx: HandlerContext) => {
      await subCtx.emitStage("masking", { message: "child-noise" });
      await subCtx.emitStage("propagating", { message: "more-noise" });
      return stubMask();
    }) as unknown as EditRegionDeps["runMask"];
    const deps = makeDeps({ runMask });

    await runEditRegion(BASE_ARGS, ctx, deps);

    // Parent emits exactly one "masking" and one "propagating" — sub-ctx
    // noise is swallowed.
    const maskingCount = stages.filter((s) => s.stage === "masking").length;
    const propCount = stages.filter((s) => s.stage === "propagating").length;
    expect(maskingCount).toBe(1);
    expect(propCount).toBe(1);
  });
});

describe("editRegionLongHandler registration", () => {
  beforeEach(() => {
    vi.resetModules();
  });
  afterEach(() => {
    vi.resetModules();
  });

  it("is registered in the long-handler registry after registerDefaultHandlers", async () => {
    const { getLongHandler, clearHandlers } = await import(
      "@/lib/tools/dispatch"
    );
    const { registerDefaultHandlers } = await import("@/lib/tools/handlers");
    clearHandlers();
    registerDefaultHandlers(true);
    const h = getLongHandler("edit_region");
    expect(h).toBeDefined();
    expect(h?.name).toBe("edit_region");
  });
});

describe("runEditRegion — KARD-12 feature flags", () => {
  it("defaults stamp all flags on and record them in the masking payload + output", async () => {
    const { ctx, stages } = makeCtx();
    const deps = makeDeps({ flags: KARD_FLAGS_DEFAULT });
    const out = await runEditRegion(BASE_ARGS, ctx, deps);

    const masking = stages.find((s) => s.stage === "masking");
    expect(masking?.opts.payload).toMatchObject({ flags: KARD_FLAGS_DEFAULT });
    expect((out as EditRegionOutput).flags).toEqual(KARD_FLAGS_DEFAULT);
  });

  it("ENABLE_FREEINIT=off drops the flag from the VACE payload", async () => {
    const { ctx } = makeCtx();
    const deps = makeDeps({
      flags: { ...KARD_FLAGS_DEFAULT, enable_freeinit: false },
    });
    await runEditRegion(BASE_ARGS, ctx, deps);
    const call = (deps.propagateVace as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(call.options.enable_freeinit).toBe(false);
  });

  it("ENABLE_MASKED_CFG=off collapses outside-mask guidance to the inside value", async () => {
    const { ctx } = makeCtx();
    const deps = makeDeps({
      flags: { ...KARD_FLAGS_DEFAULT, enable_masked_cfg: false },
    });
    await runEditRegion(BASE_ARGS, ctx, deps);
    const call = (deps.propagateVace as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(call.options.guidance_scale_outside_mask).toBe(
      KARD_VACE_DEFAULTS.guidance_scale_inside_mask,
    );
  });

  it("both CFG + FreeInit off — VACE runs single-scale with no freeinit", async () => {
    const { ctx } = makeCtx();
    const deps = makeDeps({
      flags: {
        ...KARD_FLAGS_DEFAULT,
        enable_freeinit: false,
        enable_masked_cfg: false,
      },
    });
    await runEditRegion(BASE_ARGS, ctx, deps);
    const opts = (deps.propagateVace as ReturnType<typeof vi.fn>).mock.calls[0][0]
      .options;
    expect(opts.enable_freeinit).toBe(false);
    expect(opts.guidance_scale_outside_mask).toBe(
      KARD_VACE_DEFAULTS.guidance_scale_inside_mask,
    );
  });

  it("retry attempt reuses the same flag-derived VACE options", async () => {
    const { ctx } = makeCtx();
    const verifyPropagation = vi
      .fn<() => Promise<VerifyEditOutput>>()
      .mockResolvedValueOnce({ verdict: "fail", score: 2, notes: "drift" })
      .mockResolvedValueOnce({ verdict: "pass", score: 5, notes: "clean" });
    const deps = makeDeps({
      flags: { ...KARD_FLAGS_DEFAULT, enable_freeinit: false },
      verifyPropagation,
    });
    await runEditRegion(BASE_ARGS, ctx, deps);
    const calls = (deps.propagateVace as ReturnType<typeof vi.fn>).mock.calls;
    expect(calls).toHaveLength(2);
    expect(calls[0][0].options.enable_freeinit).toBe(false);
    expect(calls[1][0].options.enable_freeinit).toBe(false);
  });

  it("readFlags callback is used when flags literal is not provided", async () => {
    const { ctx } = makeCtx();
    const readFlags = vi.fn(() => ({
      ...KARD_FLAGS_DEFAULT,
      enable_masked_cfg: false,
    }));
    const deps = makeDeps({ flags: undefined, readFlags });
    await runEditRegion(BASE_ARGS, ctx, deps);
    expect(readFlags).toHaveBeenCalledTimes(1);
    const call = (deps.propagateVace as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(call.options.guidance_scale_outside_mask).toBe(
      KARD_VACE_DEFAULTS.guidance_scale_inside_mask,
    );
  });
});

describe("runEditRegion — KARD-8 targeted resample", () => {
  const FAILING_VERIFY = vi
    .fn<() => Promise<VerifyEditOutput>>()
    .mockResolvedValueOnce({ verdict: "fail", score: 2, notes: "drift" })
    .mockResolvedValueOnce({ verdict: "pass", score: 5, notes: "clean" });

  beforeEach(() => {
    FAILING_VERIFY.mockClear();
    FAILING_VERIFY.mockResolvedValueOnce({ verdict: "fail", score: 2, notes: "drift" });
    FAILING_VERIFY.mockResolvedValueOnce({ verdict: "pass", score: 5, notes: "clean" });
  });

  it("tries targetedResample first when the flag is on, falls back to reseed on no_op", async () => {
    const { ctx } = makeCtx();
    const targetedResample = vi.fn(async () => {
      const { TargetedResampleError } = await import("./targeted-resample");
      throw new TargetedResampleError(
        "no_op",
        "targeted resample declined: no_bad_ranges",
      );
    });
    const computeFrameDiff = vi.fn(async () => ({
      frames: [{ t_s: 0, ssim: 0.99, diff_score: 0.01 }],
      mean_ssim: 0.99,
      mean_diff: 0.01,
    }));
    const deps = makeDeps({
      flags: { ...KARD_FLAGS_DEFAULT },
      verifyPropagation: FAILING_VERIFY,
      targetedResample,
      computeFrameDiff,
    });

    const out = await runEditRegion(BASE_ARGS, ctx, deps);
    expect(targetedResample).toHaveBeenCalledTimes(1);
    expect(computeFrameDiff).toHaveBeenCalledTimes(1);
    // Fell back to reseed — propagateVace called twice (initial + retry).
    expect((deps.propagateVace as ReturnType<typeof vi.fn>).mock.calls).toHaveLength(2);
    expect(out.retry_strategy).toBe("reseed");
    expect(out.retried).toBe(true);
  });

  it("uses the targeted resample output as the retry when it succeeds", async () => {
    const { ctx } = makeCtx();
    const targetedResample = vi.fn(async () => ({
      outputVideoUrl: "https://scratch/resampled.mp4",
      decision: {
        action: "resample" as const,
        ranges: [
          { start_s: 1, end_s: 2, worst_ssim: 0.4, frame_count: 3 },
        ],
      },
      segments: [
        {
          range: { start_s: 1, end_s: 2, worst_ssim: 0.4, frame_count: 3 },
          videoUrl: "https://scratch/seg.mp4",
          seed: 42,
        },
      ],
    }));
    const computeFrameDiff = vi.fn(async () => ({
      frames: [
        { t_s: 0, ssim: 0.97, diff_score: 0.03 },
        { t_s: 1, ssim: 0.4, diff_score: 0.6 },
      ],
      mean_ssim: 0.68,
      mean_diff: 0.32,
    }));
    const deps = makeDeps({
      flags: { ...KARD_FLAGS_DEFAULT },
      verifyPropagation: FAILING_VERIFY,
      targetedResample,
      computeFrameDiff,
    });

    const out = await runEditRegion(BASE_ARGS, ctx, deps);
    expect(targetedResample).toHaveBeenCalledTimes(1);
    // No reseed — propagateVace stayed at one call.
    expect((deps.propagateVace as ReturnType<typeof vi.fn>).mock.calls).toHaveLength(1);
    expect(out.retry_strategy).toBe("targeted_resample");

    // Composite ran against the resampled output, not the first-pass propagated URL.
    const compArg = (deps.composite as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(compArg.generatedVideoUrl).toBe("https://scratch/resampled.mp4");
  });

  it("flag off → skips targeted resample entirely, goes straight to reseed", async () => {
    const { ctx } = makeCtx();
    const targetedResample = vi.fn();
    const computeFrameDiff = vi.fn();
    const deps = makeDeps({
      flags: { ...KARD_FLAGS_DEFAULT, enable_targeted_resample: false },
      verifyPropagation: FAILING_VERIFY,
      targetedResample,
      computeFrameDiff,
    });
    const out = await runEditRegion(BASE_ARGS, ctx, deps);

    expect(targetedResample).not.toHaveBeenCalled();
    expect(computeFrameDiff).not.toHaveBeenCalled();
    expect(out.retry_strategy).toBe("reseed");
    expect((deps.propagateVace as ReturnType<typeof vi.fn>).mock.calls).toHaveLength(2);
  });

  it("retry_strategy is null when the first verify passes", async () => {
    const { ctx } = makeCtx();
    const deps = makeDeps(); // default verifier passes
    const out = await runEditRegion(BASE_ARGS, ctx, deps);
    expect(out.retry_strategy).toBeNull();
    expect(out.retried).toBe(false);
  });

  it("real targeted-resample errors (not no_op) surface as verification_failed_after_retry", async () => {
    const { ctx } = makeCtx();
    const targetedResample = vi.fn(async () => {
      const { TargetedResampleError } = await import("./targeted-resample");
      throw new TargetedResampleError("vace_failed", "vace died on segment 0");
    });
    const computeFrameDiff = vi.fn(async () => ({
      frames: [{ t_s: 1, ssim: 0.4, diff_score: 0.6 }],
      mean_ssim: 0.4,
      mean_diff: 0.6,
    }));
    const deps = makeDeps({
      flags: { ...KARD_FLAGS_DEFAULT },
      verifyPropagation: FAILING_VERIFY,
      targetedResample,
      computeFrameDiff,
    });
    await expect(runEditRegion(BASE_ARGS, ctx, deps)).rejects.toMatchObject({
      code: "verification_failed_after_retry",
    });
  });
});

describe("runEditRegion — KARD-9 remove mode", () => {
  const REMOVE_ARGS = {
    video_id: VIDEO_ID,
    object_description: "the white coffee cup",
    instruction: "remove the coffee cup from the table",
    mode: "remove" as const,
  };

  it("rewrites Flux + VACE prompts with an inpaint directive", async () => {
    const { ctx } = makeCtx();
    const deps = makeDeps();
    await runEditRegion(REMOVE_ARGS, ctx, deps);

    const fluxCall = (deps.editKeyframe as ReturnType<typeof vi.fn>).mock
      .calls[0][0];
    const vaceCall = (deps.propagateVace as ReturnType<typeof vi.fn>).mock
      .calls[0][0];

    expect(fluxCall.instruction).toMatch(/remove the white coffee cup/i);
    expect(fluxCall.instruction).toMatch(/inpaint/i);
    expect(fluxCall.instruction).toMatch(/outside the mask/i);
    expect(vaceCall.instruction).toBe(fluxCall.instruction);
  });

  it("keeps the user's original instruction for the verifier", async () => {
    const { ctx } = makeCtx();
    const deps = makeDeps();
    await runEditRegion(REMOVE_ARGS, ctx, deps);

    const verifyCall = (
      deps.verifyPropagation as ReturnType<typeof vi.fn>
    ).mock.calls[0][0];
    expect(verifyCall.instruction).toBe(
      "remove the coffee cup from the table",
    );
  });

  it("emits mode=remove in the masking stage payload", async () => {
    const { ctx, stages } = makeCtx();
    const deps = makeDeps();
    await runEditRegion(REMOVE_ARGS, ctx, deps);
    const masking = stages.find((s) => s.stage === "masking");
    expect(masking?.opts.payload).toMatchObject({ mode: "remove" });
  });

  it("does not emit scene_graph for remove mode", async () => {
    const { ctx, stages } = makeCtx();
    const deps = makeDeps();
    await runEditRegion(REMOVE_ARGS, ctx, deps);
    expect(stages.map((s) => s.stage)).not.toContain("scene_graph");
    expect(deps.extractSceneGraph).not.toHaveBeenCalled();
  });

  it("retry uses the rewritten inpaint prompt, not the user's text", async () => {
    const { ctx } = makeCtx();
    const verifyPropagation = vi
      .fn<() => Promise<VerifyEditOutput>>()
      .mockResolvedValueOnce({ verdict: "fail", score: 2, notes: "still visible" })
      .mockResolvedValueOnce({ verdict: "pass", score: 5, notes: "clean" });
    const deps = makeDeps({ verifyPropagation });
    await runEditRegion(REMOVE_ARGS, ctx, deps);

    const vaceCalls = (deps.propagateVace as ReturnType<typeof vi.fn>).mock
      .calls;
    expect(vaceCalls).toHaveLength(2);
    for (const c of vaceCalls) {
      expect(c[0].instruction).toMatch(/inpaint/i);
    }
    // Verifier always sees the user instruction, including on retry.
    const verifyCalls = (
      deps.verifyPropagation as ReturnType<typeof vi.fn>
    ).mock.calls;
    expect(verifyCalls).toHaveLength(2);
    for (const c of verifyCalls) {
      expect(c[0].instruction).toBe("remove the coffee cup from the table");
    }
  });

  it("returns mode=remove in the EditRegionOutput", async () => {
    const { ctx } = makeCtx();
    const deps = makeDeps({
      structureIntent: vi.fn(async () => stubIntent("removal")),
    });
    const out = await runEditRegion(REMOVE_ARGS, ctx, deps);
    expect(out.mode).toBe("remove");
    expect(out.edit_class).toBe("removal");
  });
});

describe("runEditRegion — KARD-10 insert mode", () => {
  const INSERT_ARGS = {
    video_id: VIDEO_ID,
    object_description: "the empty space behind the tree",
    instruction: "a t-rex behind the tree",
    mode: "insert" as const,
  };

  it("feeds Flux + VACE the scene-graph-aware insert prompt", async () => {
    const { ctx } = makeCtx();
    const deps = makeDeps();
    await runEditRegion(INSERT_ARGS, ctx, deps);

    const fluxCall = (deps.editKeyframe as ReturnType<typeof vi.fn>).mock
      .calls[0][0];
    const vaceCall = (deps.propagateVace as ReturnType<typeof vi.fn>).mock
      .calls[0][0];

    expect(fluxCall.instruction).toMatch(/Insert a t-rex behind the tree/);
    expect(fluxCall.instruction).toMatch(/Place it at the masked region/);
    // Scene graph signals
    expect(fluxCall.instruction).toMatch(/depth order/i);
    expect(fluxCall.instruction).toMatch(/lighting/i);
    expect(fluxCall.instruction).toMatch(/upper-right/); // from stubSceneGraph
    expect(fluxCall.instruction).toMatch(/5000K/);
    // Flux + VACE share the same rewritten prompt
    expect(vaceCall.instruction).toBe(fluxCall.instruction);
  });

  it("passes depth_map_url into Flux and VACE", async () => {
    const { ctx } = makeCtx();
    const deps = makeDeps();
    await runEditRegion(INSERT_ARGS, ctx, deps);
    const fluxCall = (deps.editKeyframe as ReturnType<typeof vi.fn>).mock
      .calls[0][0];
    const vaceCall = (deps.propagateVace as ReturnType<typeof vi.fn>).mock
      .calls[0][0];
    expect(fluxCall.depthImageUrl).toBe("https://cdn/depth.mp4");
    expect(vaceCall.depthVideoUrl).toBe("https://cdn/depth.mp4");
  });

  it("does NOT invert the mask for insert mode", async () => {
    const { ctx } = makeCtx();
    const deps = makeDeps();
    const out = await runEditRegion(INSERT_ARGS, ctx, deps);
    expect(deps.invertMaskVideo).not.toHaveBeenCalled();
    expect(out.mask_inverted).toBe(false);
    // Flux received the ORIGINAL mask URL, not inverted
    const fluxCall = (deps.editKeyframe as ReturnType<typeof vi.fn>).mock
      .calls[0][0];
    expect(fluxCall.maskImageUrl).toBe("https://cdn/mask.mp4");
  });

  it("threads reference_image_url into the insert prompt when provided", async () => {
    const { ctx } = makeCtx();
    const deps = makeDeps();
    await runEditRegion(
      {
        ...INSERT_ARGS,
        reference_image_url: "https://example.com/ref.jpg",
      },
      ctx,
      deps,
    );
    const fluxCall = (deps.editKeyframe as ReturnType<typeof vi.fn>).mock
      .calls[0][0];
    expect(fluxCall.instruction).toMatch(/reference image/i);
  });

  it("emits scene_graph stage before keyframe_edit", async () => {
    const { ctx, stages } = makeCtx();
    const deps = makeDeps();
    await runEditRegion(INSERT_ARGS, ctx, deps);
    const names = stages.map((s) => s.stage);
    expect(names.indexOf("scene_graph")).toBeLessThan(
      names.indexOf("keyframe_edit"),
    );
  });

  it("returns mode=insert + edit_class from intent", async () => {
    const { ctx } = makeCtx();
    const deps = makeDeps({
      structureIntent: vi.fn(async () => stubIntent("insertion")),
    });
    const out = await runEditRegion(INSERT_ARGS, ctx, deps);
    expect(out.mode).toBe("insert");
    expect(out.edit_class).toBe("insertion");
  });
});

describe("runEditRegion — KARD-11 replace_background mode", () => {
  const BG_ARGS = {
    video_id: VIDEO_ID,
    object_description: "everything except the subject",
    instruction: "replace the background with a beach at sunset",
    mode: "replace_background" as const,
  };

  it("inverts the mask once per job and threads the inverted URL downstream", async () => {
    const { ctx } = makeCtx();
    const deps = makeDeps();
    await runEditRegion(BG_ARGS, ctx, deps);

    expect(deps.invertMaskVideo).toHaveBeenCalledTimes(1);
    const invertArgs = (deps.invertMaskVideo as ReturnType<typeof vi.fn>).mock
      .calls[0][0];
    expect(invertArgs.maskVideoUrl).toBe("https://cdn/mask.mp4");
    expect(invertArgs.video_id).toBe(VIDEO_ID);
    expect(invertArgs.job_id).toBe(JOB_ID);

    // Flux, VACE, verifier, composite all see the INVERTED mask URL.
    const inverted = "https://cdn/mask.mp4#inverted";
    const fluxCall = (deps.editKeyframe as ReturnType<typeof vi.fn>).mock
      .calls[0][0];
    const vaceCall = (deps.propagateVace as ReturnType<typeof vi.fn>).mock
      .calls[0][0];
    const verifyCall = (
      deps.verifyPropagation as ReturnType<typeof vi.fn>
    ).mock.calls[0][0];
    const compCall = (deps.composite as ReturnType<typeof vi.fn>).mock
      .calls[0][0];
    expect(fluxCall.maskImageUrl).toBe(inverted);
    expect(vaceCall.maskVideoUrl).toBe(inverted);
    expect(verifyCall.maskPreviewUrl).toBe(inverted);
    expect(compCall.maskVideoUrl).toBe(inverted);
  });

  it("surfaces mask_inverted=true in the output + keyframe_edit payload", async () => {
    const { ctx, stages } = makeCtx();
    const deps = makeDeps();
    const out = await runEditRegion(BG_ARGS, ctx, deps);

    expect(out.mask_inverted).toBe(true);
    const kf = stages.find((s) => s.stage === "keyframe_edit");
    expect(kf?.opts.payload).toMatchObject({ mask_inverted: true });
  });

  it("feeds Flux + VACE the subject-preservation prompt with scene graph signals", async () => {
    const { ctx } = makeCtx();
    const deps = makeDeps();
    await runEditRegion(BG_ARGS, ctx, deps);
    const fluxCall = (deps.editKeyframe as ReturnType<typeof vi.fn>).mock
      .calls[0][0];

    expect(fluxCall.instruction).toMatch(
      /replace the background with a beach at sunset/i,
    );
    expect(fluxCall.instruction).toMatch(/outside the mask is the subject/);
    expect(fluxCall.instruction).toMatch(/pixel-identical/);
    // Scene-graph signals
    expect(fluxCall.instruction).toMatch(/camera angle/i);
    expect(fluxCall.instruction).toMatch(/horizon/i);
    expect(fluxCall.instruction).toMatch(/upper-right key/);
  });

  it("wraps invertMaskVideo failures as mask_failed", async () => {
    const { ctx } = makeCtx();
    const deps = makeDeps({
      invertMaskVideo: vi.fn(async () => {
        throw new Error("ffmpeg died");
      }),
    });
    await expect(runEditRegion(BG_ARGS, ctx, deps)).rejects.toMatchObject({
      code: "mask_failed",
    });
    // Downstream stages should not have run.
    expect(deps.editKeyframe).not.toHaveBeenCalled();
  });

  it("emits scene_graph stage for replace_background and invertMaskVideo runs after it", async () => {
    const invertCalls: number[] = [];
    const order: string[] = [];
    const { ctx } = makeCtx();
    const deps = makeDeps({
      extractSceneGraph: vi.fn(async () => {
        order.push("scene_graph_done");
        return stubSceneGraph();
      }),
      invertMaskVideo: vi.fn(async (input) => {
        order.push("invert_done");
        invertCalls.push(1);
        return {
          maskVideoUrl: `${input.maskVideoUrl}#inverted`,
          storageKey: `${BUCKETS.masks}/${input.video_id}/inverted/${input.job_id}.mp4`,
        };
      }),
    });
    await runEditRegion(BG_ARGS, ctx, deps);
    expect(invertCalls).toHaveLength(1);
    expect(order).toEqual(["scene_graph_done", "invert_done"]);
  });
});

describe("vaceOptionsFromFlags", () => {
  it("defaults to the canonical VACE options when everything is on", () => {
    expect(vaceOptionsFromFlags(KARD_FLAGS_DEFAULT)).toEqual(KARD_VACE_DEFAULTS);
  });

  it("mirrors the default for LORA and TARGETED_RESAMPLE (no VACE effect)", () => {
    const out = vaceOptionsFromFlags({
      ...KARD_FLAGS_DEFAULT,
      enable_lora: false,
      enable_targeted_resample: false,
    });
    expect(out).toEqual(KARD_VACE_DEFAULTS);
  });
});

// sanity — the error class surfaces
describe("EditRegionError", () => {
  it("carries a code and name", () => {
    const e = new EditRegionError("mask_failed", "x");
    expect(e.code).toBe("mask_failed");
    expect(e.name).toBe("EditRegionError");
  });
});
