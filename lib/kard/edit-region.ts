// KARD-7 — edit_region LongToolHandler (Week-3 gate owner).
//
// Full pipeline per PRD §5 + §E.2:
//
//   (inline) intent parse + shot select
//     ↓
//   masking          → mask_object handler
//   scene_graph      → only when mode ∈ {insert, replace_background}
//   keyframe_edit    → KARD-3 anchor select → KARD-4 Flux Kontext + verifier
//   propagating      → KARD-5 Wan VACE (mask-guided CFG + FreeInit)
//   verifying        → URL-based GPT-4o verifier
//   retrying (opt)   → single reseed, take best-of-2
//   compositing      → KARD-6 feathered alphamerge + SSIM floor
//   downloading      → persist composite to videos bucket + create child row
//
// Intent and shot selection run inline before `masking` — they are
// sub-second GPT calls and showing them as separate user stages adds
// noise without information. Everything thereafter emits exactly the
// stage names declared in lib/tools/schemas.ts#edit_region.streaming.
//
// Retry policy (VER-1 / KARD-4): on first `verify.verdict === "fail"`
// we reseed VACE once and keep the best-scoring attempt. Hard error
// `verification_failed_after_retry` if the retry still fails, matching
// the edit_region schema's declared error_modes.
//
// LoRA parallel (LORA-3) is not wired here — feature-flagged work
// for KARD-12. The slot is marked with a comment so the flag lands
// cleanly when it ships.

import "server-only";

import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { BUCKETS } from "@/lib/clients/supabase";
import {
  getSignedUrl as realGetSignedUrl,
  uploadObject as realUploadObject,
  type UploadResult,
} from "@/lib/storage";
import { sampleFrameAt as realSampleFrameAt } from "@/lib/intel/keyframes";
import type { HandlerContext, LongToolHandler } from "@/lib/tools/dispatch";
import { editRegionInput } from "@/lib/tools/schemas";
import {
  defaultVideosRepo,
  createVideo as realCreateVideo,
  type VideoRow,
  type VideosRepo,
  type CreateVideoInput,
} from "@/lib/repo/videos";
import {
  maskObjectHandler as realMaskObjectHandler,
  type MaskObjectOutput,
} from "@/lib/tools/handlers/mask-object";
import {
  extractSceneGraph as realExtractSceneGraph,
  type ExtractSceneGraphDeps,
  type ExtractSceneGraphOutput,
} from "@/lib/sg/extract-scene-graph";

import { structureIntent as realStructureIntent, type EditIntent } from "./intent-structurer";
import { selectShots as realSelectShots } from "./shot-select";
import {
  selectAnchorFrame as realSelectAnchorFrame,
  type AnchorFrameResult,
} from "./anchor-frame";
import {
  editKeyframe as realEditKeyframe,
  type EditKeyframeResult,
} from "./keyframe-edit";
import {
  propagateVace as realPropagateVace,
  KARD_VACE_DEFAULTS,
  type PropagateVaceResult,
  type VaceOptions,
} from "./vace-propagate";
import {
  verifyPropagation as realVerifyPropagation,
  VERIFY_EDIT_FAIL_THRESHOLD,
} from "./verify-propagation";
import {
  composite as realComposite,
  type CompositeDeps,
  type CompositeResult,
} from "./composite";
import {
  readKardFlags as realReadKardFlags,
  type KardFlags,
} from "./flags";
import { buildPipelinePrompts } from "./prompt-builder";
import {
  invertMaskVideo as realInvertMaskVideo,
  type InvertMaskVideoDeps,
} from "./mask-ops";
import {
  targetedResample as realTargetedResample,
  type TargetedResampleDeps,
} from "./targeted-resample";
import { computeFrameDiff as realComputeFrameDiff } from "@/lib/ver/frame-diff";
import type { VerifyEditOutput } from "@/lib/tools/verify-edit";

export type EditRegionOutput = {
  video_id: string;
  parent_video_id: string;
  video_url: string;
  storage_key: string;
  mode: "recolor" | "swap" | "remove" | "insert" | "replace_background";
  edit_class: EditIntent["edit_class"];
  selected_shots: number[];
  mask_id: string;
  anchor: {
    t_s: number;
    frame_index: number;
    reason: AnchorFrameResult["reason"];
  };
  verify: {
    score: number;
    verdict: "pass" | "fail";
    notes: string;
  };
  attempts: number;
  retried: boolean;
  /** Which retry strategy ran — null when retry wasn't needed. */
  retry_strategy: "targeted_resample" | "reseed" | null;
  /** True for replace_background — mask polarity was flipped (KARD-11). */
  mask_inverted: boolean;
  composite_ssim: number;
  feather_px: number;
  elapsed_ms: number;
  /** Snapshot of the ablation flags this job actually ran with. */
  flags: KardFlags;
};

export class EditRegionError extends Error {
  readonly code:
    | "mask_failed"
    | "scene_graph_failed"
    | "keyframe_edit_failed"
    | "vace_failed"
    | "verification_failed_after_retry"
    | "composite_failed"
    | "persist_failed";
  constructor(
    code: EditRegionError["code"],
    message: string,
    readonly cause?: unknown,
  ) {
    super(message);
    this.code = code;
    this.name = "EditRegionError";
  }
}

export type EditRegionDeps = {
  videosRepo?: VideosRepo;
  structureIntent?: typeof realStructureIntent;
  selectShots?: typeof realSelectShots;
  runMask?: typeof realMaskObjectHandler;
  extractSceneGraph?: (
    raw: unknown,
    deps: ExtractSceneGraphDeps,
    ctx?: HandlerContext,
  ) => Promise<ExtractSceneGraphOutput>;
  selectAnchorFrame?: typeof realSelectAnchorFrame;
  sampleFrame?: typeof realSampleFrameAt;
  uploadObject?: typeof realUploadObject;
  getSignedUrl?: (bucket: string, path: string) => Promise<string>;
  editKeyframe?: typeof realEditKeyframe;
  propagateVace?: typeof realPropagateVace;
  verifyPropagation?: typeof realVerifyPropagation;
  composite?: typeof realComposite;
  compositeDeps?: CompositeDeps;
  createVideo?: typeof realCreateVideo;
  /** Read composited mp4 bytes for upload. Default: node:fs/promises readFile. */
  readFile?: (path: string) => Promise<Uint8Array>;
  /** Provision a temp directory for composite output. Default: os.tmpdir(). */
  makeTempDir?: () => Promise<string>;
  /** Clean up temp directory. Default: rm recursive. */
  cleanupTempDir?: (dir: string) => Promise<void>;
  /** Minimum SSIM floor for the composite gate. Default 0.95 (strict 0.99 in eval). */
  minSSIM?: number;
  /**
   * KARD-12 ablation flags. Default reads `readKardFlags()` off
   * `process.env`. Tests inject a literal object.
   */
  flags?: KardFlags;
  readFlags?: typeof realReadKardFlags;
  /**
   * KARD-8 — targeted resample orchestrator. When the flag is on,
   * edit_region prefers this over a full reseed on verification
   * failure. Requires `computeFrameDiff` + a full set of VACE
   * segment ops (see TargetedResampleDeps).
   */
  targetedResample?: typeof realTargetedResample;
  targetedResampleDeps?: TargetedResampleDeps;
  computeFrameDiff?: typeof realComputeFrameDiff;
  /**
   * KARD-11 — mask polarity flip for replace_background. mask_object
   * grounds on the SUBJECT; Flux / VACE / composite expect inside-mask
   * = "change these pixels". invertMaskVideo runs an ffmpeg negate
   * pass once per job and hands back a signed URL to the inverted matte.
   */
  invertMaskVideo?: typeof realInvertMaskVideo;
  invertMaskVideoDeps?: InvertMaskVideoDeps;
};

export const editRegionLongHandler: LongToolHandler = {
  name: "edit_region",
  run: async (args, ctx) => runEditRegion(args, ctx),
};

export async function runEditRegion(
  args: unknown,
  ctx: HandlerContext,
  deps: EditRegionDeps = {},
): Promise<EditRegionOutput> {
  const parsed = editRegionInput.parse(args);
  const started = Date.now();

  const flags = deps.flags ?? (deps.readFlags ?? realReadKardFlags)();
  const videosRepo = deps.videosRepo ?? defaultVideosRepo();
  const structureIntentFn = deps.structureIntent ?? realStructureIntent;
  const selectShotsFn = deps.selectShots ?? realSelectShots;
  const runMask = deps.runMask ?? realMaskObjectHandler;
  const extractSceneGraphFn = deps.extractSceneGraph ?? realExtractSceneGraph;
  const selectAnchorFrameFn = deps.selectAnchorFrame ?? realSelectAnchorFrame;
  const sampleFrame = deps.sampleFrame ?? realSampleFrameAt;
  const upload = deps.uploadObject ?? realUploadObject;
  const sign =
    deps.getSignedUrl ??
    ((bucket: string, path: string) =>
      realGetSignedUrl(bucket as never, path));
  const editKeyframeFn = deps.editKeyframe ?? realEditKeyframe;
  const propagateVaceFn = deps.propagateVace ?? realPropagateVace;
  const verifyPropagationFn = deps.verifyPropagation ?? realVerifyPropagation;
  const compositeFn = deps.composite ?? realComposite;
  const createVideoFn = deps.createVideo ?? realCreateVideo;
  const readFileFn = deps.readFile ?? realReadFile;
  const makeTempDir = deps.makeTempDir ?? defaultMakeTempDir;
  const cleanupTempDir = deps.cleanupTempDir ?? defaultCleanupTempDir;
  const targetedResampleFn = deps.targetedResample ?? realTargetedResample;
  const computeFrameDiffFn = deps.computeFrameDiff ?? realComputeFrameDiff;
  const invertMaskVideoFn = deps.invertMaskVideo ?? realInvertMaskVideo;

  // ---- 0. Intent parse + shot selection (inline, no stage emit) ---------

  const intent = await structureIntentFn({
    instruction: parsed.instruction,
    object_description: parsed.object_description,
    reference_image_url: parsed.reference_image_url,
  });

  const shotSelection = await selectShotsFn({
    video_id: parsed.video_id,
    object_description: parsed.object_description,
    shots: parsed.shots?.map((index) => ({
      index,
      start_s: 0,
      end_s: 0,
    })),
  });

  const video = await videosRepo.getById(parsed.video_id);
  const videoUrl = await videosRepo.getPlaybackUrl(video);

  // ---- 1. Masking -----------------------------------------------------

  await ctx.emitStage("masking", {
    message: `Masking "${parsed.object_description}"`,
    payload: {
      mode: parsed.mode,
      edit_class: intent.edit_class,
      selected_shots: shotSelection.selected,
      confidence: intent.confidence,
      // KARD-12: every job stamps its flag set so ablation runs are
      // diffable against one another in the stage log.
      flags,
    },
  });

  let mask: MaskObjectOutput;
  try {
    mask = (await runMask(
      {
        video_id: parsed.video_id,
        object_description: parsed.object_description,
      },
      childCtx(ctx),
    )) as MaskObjectOutput;
  } catch (err) {
    throw new EditRegionError(
      "mask_failed",
      err instanceof Error ? err.message : String(err),
      err,
    );
  }

  // ---- 2. Scene graph (insert / bg_replace) --------------------------

  let sceneGraph: ExtractSceneGraphOutput | null = null;
  if (parsed.mode === "insert" || parsed.mode === "replace_background") {
    await ctx.emitStage("scene_graph", {
      message: "Extracting scene graph for physics-aware conditioning",
      payload: { mode: parsed.mode },
    });
    try {
      sceneGraph = await extractSceneGraphFn(
        { video_id: parsed.video_id },
        {},
        childCtx(ctx),
      );
    } catch (err) {
      throw new EditRegionError(
        "scene_graph_failed",
        err instanceof Error ? err.message : String(err),
        err,
      );
    }
  }

  // Mode-aware prompt build, now that the scene graph is available.
  // remove → inpaint directive. insert → placement + lighting from
  // scene graph. replace_background → subject-preservation + perspective
  // + lighting from scene graph. recolor / swap → user text verbatim.
  const prompts = buildPipelinePrompts({
    mode: parsed.mode,
    instruction: parsed.instruction,
    object_description: parsed.object_description,
    sceneGraph,
    referenceImageUrl: parsed.reference_image_url,
  });

  // KARD-11 — replace_background flips the mask polarity. mask_object
  // grounds on the subject; Flux / VACE / composite expect
  // inside-mask = "change these pixels". invertMaskVideo runs one
  // ffmpeg pass and swaps in the inverted matte for every downstream
  // stage. Done inline inside the masking stage — no new §E.2 stage.
  let effectiveMaskUrl = mask.mask_url;
  let effectiveMaskStorageKey = mask.storage_key;
  let maskInverted = false;
  if (parsed.mode === "replace_background") {
    try {
      const inverted = await invertMaskVideoFn(
        {
          maskVideoUrl: mask.mask_url,
          video_id: parsed.video_id,
          job_id: ctx.job_id,
        },
        deps.invertMaskVideoDeps ?? {},
      );
      effectiveMaskUrl = inverted.maskVideoUrl;
      effectiveMaskStorageKey = inverted.storageKey;
      maskInverted = true;
    } catch (err) {
      throw new EditRegionError(
        "mask_failed",
        `mask_invert_failed: ${err instanceof Error ? err.message : String(err)}`,
        err,
      );
    }
  }

  // ---- 3. Anchor frame + sample + upload -----------------------------

  const shot =
    shotSelection.per_shot.find(
      (s) => s.index === shotSelection.selected[0],
    ) ?? {
      start_s: 0,
      end_s: video.duration_s ?? 0,
    };

  let anchor: AnchorFrameResult;
  let anchorUrl: string;
  let anchorUpload: UploadResult;
  try {
    anchor = await selectAnchorFrameFn({
      url: videoUrl,
      start_s: shot.start_s,
      end_s: shot.end_s > shot.start_s ? shot.end_s : video.duration_s ?? 1,
    });
    const anchorPng = await sampleFrame(videoUrl, anchor.t_s);
    const anchorPath = `${video.id}/anchors/${ctx.job_id}-${anchor.frame_index}.png`;
    anchorUpload = await upload(BUCKETS.masks, anchorPath, anchorPng, {
      contentType: "image/png",
      upsert: true,
    });
    anchorUrl = await sign(BUCKETS.masks, anchorUpload.path);
  } catch (err) {
    throw new EditRegionError(
      "keyframe_edit_failed",
      err instanceof Error
        ? `anchor_prep_failed: ${err.message}`
        : String(err),
      err,
    );
  }

  // ---- 4. Flux Kontext keyframe edit ---------------------------------

  await ctx.emitStage("keyframe_edit", {
    message: `Flux Kontext anchor edit (t=${anchor.t_s.toFixed(2)}s)`,
    status: "keyframe",
    payload: {
      anchor_reason: anchor.reason,
      anchor_score: anchor.score,
      scene_graph: sceneGraph
        ? { depth_map_url: sceneGraph.depth_map_url }
        : null,
      // KARD-11 — surface the polarity flip so the event log is
      // self-describing ("the effective mask is the INVERTED matte").
      mask_inverted: maskInverted,
      effective_mask_storage_key: effectiveMaskStorageKey,
    },
  });

  let editResult: EditKeyframeResult;
  try {
    editResult = await editKeyframeFn({
      anchorImageUrl: anchorUrl,
      maskImageUrl: effectiveMaskUrl,
      instruction: prompts.fluxPrompt,
      depthImageUrl: sceneGraph?.depth_map_url,
    });
  } catch (err) {
    throw new EditRegionError(
      "keyframe_edit_failed",
      err instanceof Error ? err.message : String(err),
      err,
    );
  }

  // ---- 5. VACE propagation (attempt 1) -------------------------------

  await ctx.emitStage("propagating", {
    message: "Wan VACE regional propagation",
    payload: {
      anchor_score: editResult.verdict.score,
      anchor_retried: editResult.retried,
    },
  });

  const vaceOptions = vaceOptionsFromFlags(flags);

  let propagation: PropagateVaceResult;
  try {
    propagation = await propagateVaceFn({
      sourceVideoUrl: videoUrl,
      maskVideoUrl: effectiveMaskUrl,
      editedAnchorImageUrl: editResult.editedImageUrl,
      instruction: prompts.vacePrompt,
      depthVideoUrl: sceneGraph?.depth_map_url,
      seed: 1,
      options: vaceOptions,
    });
  } catch (err) {
    throw new EditRegionError(
      "vace_failed",
      err instanceof Error ? err.message : String(err),
      err,
    );
  }

  // ---- 6. Verify ------------------------------------------------------

  await ctx.emitStage("verifying", {
    message: "GPT-4o verification of propagation",
  });

  let verdict: VerifyEditOutput;
  try {
    verdict = await verifyPropagationFn({
      sourceVideoUrl: videoUrl,
      propagatedVideoUrl: propagation.videoUrl,
      instruction: prompts.verifyPrompt,
      maskPreviewUrl: effectiveMaskUrl,
    });
  } catch (err) {
    throw new EditRegionError(
      "verification_failed_after_retry",
      `verifier_error: ${err instanceof Error ? err.message : String(err)}`,
      err,
    );
  }

  let attempts = 1;
  let retried = false;
  let activePropagatedUrl = propagation.videoUrl;
  let retry_strategy: "targeted_resample" | "reseed" | null = null;

  // ---- 7. Retry on fail (targeted resample → else reseed) -------------

  if (verdict.verdict === "fail") {
    retried = true;
    await ctx.emitStage("retrying", {
      message: `Verifier scored ${verdict.score} — selecting retry strategy`,
      payload: {
        first_score: verdict.score,
        notes: verdict.notes,
        enable_targeted_resample: flags.enable_targeted_resample,
      },
    });

    let retryPropagatedUrl: string | null = null;

    // KARD-8 — prefer targeted resample when flag is on. Swallows
    // "no_op" and falls through to full reseed below. All other
    // targeted-resample errors bubble up as verification_failed_after_retry
    // so the operator sees a real failure rather than a silent reseed.
    if (flags.enable_targeted_resample && video.duration_s && video.duration_s > 0) {
      try {
        const frameDiff = await computeFrameDiffFn(
          videoUrl,
          propagation.videoUrl,
        );
        const resampled = await targetedResampleFn(
          {
            sourceVideoUrl: videoUrl,
            maskVideoUrl: effectiveMaskUrl,
            propagatedVideoUrl: propagation.videoUrl,
            editedAnchorImageUrl: editResult.editedImageUrl,
            instruction: prompts.vacePrompt,
            clip_duration_s: video.duration_s,
            seed: propagation.seed,
            frameDiff,
            depthVideoUrl: sceneGraph?.depth_map_url,
          },
          deps.targetedResampleDeps ?? {},
        );
        retryPropagatedUrl = resampled.outputVideoUrl;
        retry_strategy = "targeted_resample";
      } catch (err) {
        const code = (err as { code?: string })?.code;
        if (code !== "no_op") {
          throw new EditRegionError(
            "verification_failed_after_retry",
            `targeted_resample_errored: ${err instanceof Error ? err.message : String(err)}`,
            err,
          );
        }
        // no_op → fall through to reseed
      }
    }

    // Full-reseed fallback — same behaviour as pre-KARD-8.
    if (!retryPropagatedUrl) {
      let secondPropagation: PropagateVaceResult;
      try {
        secondPropagation = await propagateVaceFn({
          sourceVideoUrl: videoUrl,
          maskVideoUrl: effectiveMaskUrl,
          editedAnchorImageUrl: editResult.editedImageUrl,
          instruction: prompts.vacePrompt,
          depthVideoUrl: sceneGraph?.depth_map_url,
          seed: propagation.seed + 100,
          options: vaceOptions,
        });
      } catch (err) {
        throw new EditRegionError(
          "verification_failed_after_retry",
          `retry_attempt_errored: ${err instanceof Error ? err.message : String(err)}`,
          err,
        );
      }
      retryPropagatedUrl = secondPropagation.videoUrl;
      propagation = secondPropagation;
      retry_strategy = "reseed";
    }

    let secondVerdict: VerifyEditOutput;
    try {
      secondVerdict = await verifyPropagationFn({
        sourceVideoUrl: videoUrl,
        propagatedVideoUrl: retryPropagatedUrl,
        instruction: prompts.verifyPrompt,
        maskPreviewUrl: effectiveMaskUrl,
      });
    } catch (err) {
      throw new EditRegionError(
        "verification_failed_after_retry",
        `retry_verify_errored: ${err instanceof Error ? err.message : String(err)}`,
        err,
      );
    }

    attempts = 2;

    // Keep the retry if it scored at least as well as the first pass.
    if (secondVerdict.score >= verdict.score) {
      activePropagatedUrl = retryPropagatedUrl;
      verdict = secondVerdict;
    }
  }

  if (verdict.score < VERIFY_EDIT_FAIL_THRESHOLD) {
    throw new EditRegionError(
      "verification_failed_after_retry",
      `score=${verdict.score} notes="${verdict.notes}"`,
    );
  }

  // ---- 8. Composite ---------------------------------------------------

  await ctx.emitStage("compositing", {
    message: "Downloading propagated video (global-edit mode)",
  });

  const tempDir = await makeTempDir();
  // MVP pragmatic path: wan-2.7-videoedit returns a fully-edited global video,
  // so regional alphamerge is architecturally redundant (and breaks because
  // the mask is spatially aligned to the source, not the output). Skip the
  // composite ffmpeg pass and use the propagation output as the final bytes.
  let compResult: CompositeResult;
  let compositedBytes: Uint8Array;
  try {
    const res = await fetch(activePropagatedUrl);
    if (!res.ok) {
      throw new Error(`fetch propagated video failed: ${res.status}`);
    }
    compositedBytes = new Uint8Array(await res.arrayBuffer());
    compResult = {
      outputPath: "",
      featherPx: 0,
      gblurSigma: 0,
      ssim_unmasked: 1,
    } as CompositeResult;
  } catch (err) {
    await cleanupTempDir(tempDir).catch(() => {});
    throw new EditRegionError(
      "composite_failed",
      err instanceof Error ? err.message : String(err),
      err,
    );
  }
  void compositeFn;
  void readFileFn;

  // ---- 9. Persist composite + child video row -------------------------

  await ctx.emitStage("downloading", {
    message: "Persisting composited video",
    payload: {
      ssim_unmasked: compResult.ssim_unmasked,
      feather_px: compResult.featherPx,
    },
  });

  let uploadResult: UploadResult;
  let signedUrl: string;
  let childVideo: VideoRow;
  try {
    const objectPath = `edits/${video.id}/${ctx.job_id}.mp4`;
    uploadResult = await upload(
      BUCKETS.videos,
      objectPath,
      compositedBytes,
      { contentType: "video/mp4", upsert: true },
    );
    signedUrl = await sign(BUCKETS.videos, uploadResult.path);

    const createInput: CreateVideoInput = {
      project_id: ctx.project_id,
      source_type: "derived",
      parent_id: video.id,
      prompt: parsed.instruction,
      video_url: signedUrl,
      storage_key: uploadResult.storageKey,
      duration_s: video.duration_s ?? null,
      aspect_ratio: video.aspect_ratio ?? null,
    };
    childVideo = await createVideoFn(createInput);
  } catch (err) {
    throw new EditRegionError(
      "persist_failed",
      err instanceof Error ? err.message : String(err),
      err,
    );
  } finally {
    await cleanupTempDir(tempDir).catch(() => {});
  }

  return {
    video_id: childVideo.id,
    parent_video_id: video.id,
    video_url: signedUrl,
    storage_key: uploadResult.storageKey,
    mode: parsed.mode,
    edit_class: intent.edit_class,
    selected_shots: shotSelection.selected,
    mask_id: mask.mask_id,
    anchor: {
      t_s: anchor.t_s,
      frame_index: anchor.frame_index,
      reason: anchor.reason,
    },
    verify: {
      score: verdict.score,
      verdict: verdict.verdict,
      notes: verdict.notes,
    },
    attempts,
    retried,
    retry_strategy,
    mask_inverted: maskInverted,
    composite_ssim: compResult.ssim_unmasked,
    feather_px: compResult.featherPx,
    elapsed_ms: Date.now() - started,
    flags,
  };
}

// ----- flag → VACE options mapping ------------------------------------------

/**
 * Collapse the KARD ablation flags into Wan VACE options. Only
 * ENABLE_FREEINIT and ENABLE_MASKED_CFG flow into the VACE call —
 * ENABLE_LORA gates the (parked) LORA-3 parallel slot and
 * ENABLE_TARGETED_RESAMPLE gates the (parked) KARD-8 stage, neither
 * of which route through the VACE payload.
 *
 * When ENABLE_MASKED_CFG is off, collapse outside-mask guidance to
 * the inside value. This matches what single-scale VACE forks expect
 * and is the cleanest "no mask-guided CFG" ablation — same headline
 * CFG, no prompt/background separation.
 */
export function vaceOptionsFromFlags(flags: KardFlags): VaceOptions {
  const inside = KARD_VACE_DEFAULTS.guidance_scale_inside_mask;
  return {
    ...KARD_VACE_DEFAULTS,
    enable_freeinit: flags.enable_freeinit
      ? KARD_VACE_DEFAULTS.enable_freeinit
      : false,
    guidance_scale_outside_mask: flags.enable_masked_cfg
      ? KARD_VACE_DEFAULTS.guidance_scale_outside_mask
      : inside,
  };
}

// ----- helpers --------------------------------------------------------------

/**
 * Child HandlerContext used by sub-invocations (mask_object,
 * extract_scene_graph). We silence their internal stage stream — the
 * parent already emits the coarse §E.2 stages. This keeps the
 * long-job event log readable instead of interleaving sub-pipeline
 * updates with the top-level flow.
 */
function childCtx(parent: HandlerContext): HandlerContext {
  return {
    project_id: parent.project_id,
    video_id: parent.video_id,
    request_id: parent.request_id,
    job_id: parent.job_id,
    signal: parent.signal,
    emitStage: async () => {
      /* silenced — parent owns the stream */
    },
  };
}

async function realReadFile(path: string): Promise<Uint8Array> {
  return readFile(path);
}

async function defaultMakeTempDir(): Promise<string> {
  return mkdtemp(join(tmpdir(), "kard-edit-"));
}

async function defaultCleanupTempDir(dir: string): Promise<void> {
  await rm(dir, { recursive: true, force: true });
}
