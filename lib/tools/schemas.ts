// Tool schema registry (ORC-1). One registry, one owner.
// Frozen at SETUP-3. PRD source of truth: §E.2.
// Consumers:
//   - orchestrator  (OpenAI tool-use loop at /api/chat)
//   - dispatcher    (lib/tools/dispatch.ts — routes by tool name + class)
//   - validators    (unit tests assert every PRD tool name is present)
//   - handlers      (each tool imports its zod input schema)

import { z } from "zod";
import type { ToolClass, ToolMetadata } from "@/lib/tools/types";

// ---------- Shared primitives ----------

const VideoId = z.string().min(1);
const Instruction = z.string().min(1);
const AspectRatio = z.enum(["9:16", "1:1", "16:9", "4:5"]);

// ---------- Intelligence tools ----------

export const describeVideoInput = z.object({
  video_id: VideoId,
  detail: z.enum(["brief", "full"]).default("brief"),
});

export const sceneDetectInput = z.object({
  video_id: VideoId,
});

export const transcribeInput = z.object({
  video_id: VideoId,
  language: z.string().default("auto"),
});

export const maskObjectInput = z.object({
  video_id: VideoId,
  object_description: z.string().min(1),
  shots: z.array(z.number().int()).optional(),
});

export const extractSceneGraphInput = z.object({
  video_id: VideoId,
  proposed_object_description: z.string().optional(),
});

export const verifyEditInput = z.object({
  edited_video_id: VideoId,
  parent_video_id: VideoId,
  instruction: Instruction,
  mask_id: z.string().optional(),
});

// ---------- Generation ----------

export const generateVideoInput = z.object({
  prompt: z.string().min(1),
  duration_s: z.number().min(1).max(12).default(8),
  aspect_ratio: AspectRatio.default("9:16"),
  model: z.enum(["wan-2.2", "kling-2.1", "veo-3"]).default("wan-2.2"),
  reference_image_url: z.string().url().optional(),
});

// ---------- KARD editing ----------

export const editRegionInput = z.object({
  video_id: VideoId,
  object_description: z.string().min(1),
  instruction: Instruction,
  mode: z
    .enum(["recolor", "swap", "remove", "insert", "replace_background"])
    .default("recolor"),
  reference_image_url: z.string().url().optional(),
  shots: z.array(z.number().int()).optional(),
  preserve: z.string().optional(),
});

export const restyleInput = z.object({
  video_id: VideoId,
  style_instruction: z.string().min(1),
  strength: z.enum(["subtle", "balanced", "strong"]).default("balanced"),
  reference_image_url: z.string().url().optional(),
});

// ---------- Deterministic ----------

export const trimInput = z.object({
  video_id: VideoId,
  start_s: z.number().min(0),
  end_s: z.number().min(0),
});

export const changeSpeedInput = z.object({
  video_id: VideoId,
  speed: z.number().min(0.25).max(4),
  preserve_pitch: z.boolean().default(true),
});

export const concatInput = z.object({
  video_ids: z.array(VideoId).min(2),
});

export const splitInput = z.object({
  video_id: VideoId,
  split_points_s: z.array(z.number().min(0)).min(1),
});

export const addCaptionsInput = z.object({
  video_id: VideoId,
  style: z
    .enum(["bold_yellow", "subtle_white", "karaoke", "tiktok"])
    .default("tiktok"),
  position: z.enum(["top", "center", "bottom"]).default("bottom"),
  max_words_per_line: z.number().int().min(1).max(12).default(6),
});

export const addTextOverlayInput = z.object({
  video_id: VideoId,
  text: z.string().min(1),
  start_s: z.number().min(0),
  end_s: z.number().min(0),
  position: z.union([
    z.enum(["top", "center", "bottom"]),
    z.object({ x: z.number(), y: z.number() }),
  ]),
  style: z.enum(["hook", "cta", "lower_third", "minimal"]).default("hook"),
  animation: z.enum(["fade", "slide_up", "pop"]).default("fade"),
});

export const addMusicInput = z.object({
  video_id: VideoId,
  vibe: z.enum([
    "upbeat",
    "chill",
    "cinematic",
    "hype",
    "corporate",
    "trap",
    "lofi",
  ]),
  volume_db: z.number().default(-12),
  duck_voice: z.boolean().default(true),
});

export const addSfxInput = z.object({
  video_id: VideoId,
  sfx: z.enum(["whoosh", "impact", "sub_bass", "riser", "click", "pop"]),
  at_s: z.number().min(0),
  volume_db: z.number().default(-6),
});

export const colorGradeInput = z.object({
  video_id: VideoId,
  preset: z.enum(["warm", "teal_orange", "film", "mute", "high_contrast", "noir"]),
});

export const changeAspectRatioInput = z.object({
  video_id: VideoId,
  target: AspectRatio,
  mode: z.enum(["crop", "pad", "tracking_reframe"]).default("crop"),
  focal_subject: z.string().optional(),
});

export const exportVideoInput = z.object({
  video_id: VideoId,
  container: z.enum(["mp4", "webm"]).default("mp4"),
  aspect_ratio: AspectRatio.optional(),
  max_width: z.number().int().min(256).max(4096).default(1080),
  bitrate_kbps: z.number().int().min(500).max(40000).default(8000),
});

// ---------- Tool registry ----------

type ToolEntry = ToolMetadata & {
  input: z.ZodTypeAny;
};

export const TOOLS = {
  describe_video: {
    name: "describe_video",
    class: "intelligence" as ToolClass,
    latency: "2-5s",
    description:
      "Summarize the visual content of a video by running GPT-4o vision over sampled keyframes. Returns a 2-4 sentence description, list of prominent objects, and per-shot summary if multi-shot.",
    error_modes: ["video_not_found", "vision_api_failed"],
    input: describeVideoInput,
  },
  scene_detect: {
    name: "scene_detect",
    class: "intelligence" as ToolClass,
    latency: "1-3s",
    description:
      "Split a video into shots using PySceneDetect. Stores shot metadata on the video record.",
    error_modes: ["codec_unsupported"],
    input: sceneDetectInput,
  },
  transcribe: {
    name: "transcribe",
    class: "intelligence" as ToolClass,
    latency: "3-10s",
    description:
      "Transcribe audio via Whisper. Returns word-level timestamps used by add_captions.",
    error_modes: ["no_audio_track", "whisper_api_failed"],
    input: transcribeInput,
  },
  mask_object: {
    name: "mask_object",
    class: "intelligence" as ToolClass,
    latency: "5-15s",
    description:
      "Generate a per-frame mask for an object described in text. Runs Florence-2 grounding + SAM2 + matting. Returns mask asset + quality score. Called automatically inside edit_region; rarely called directly.",
    error_modes: ["object_not_found", "low_confidence_mask", "sam2_api_failed"],
    input: maskObjectInput,
  },
  extract_scene_graph: {
    name: "extract_scene_graph",
    class: "intelligence" as ToolClass,
    latency: "8-15s",
    description:
      "Extract structured physical scene understanding: depth map, lighting, ground plane, recommended placement for proposed inserted object. Required precursor to edit_region with mode='insert' or 'replace_background'. Called automatically inside edit_region for those modes.",
    error_modes: ["depth_api_failed", "vision_api_failed"],
    input: extractSceneGraphInput,
  },
  verify_edit: {
    name: "verify_edit",
    class: "intelligence" as ToolClass,
    latency: "3-8s",
    description:
      "Compare an edited video to its parent and the original instruction. Runs DINOv2 patch-drift + GPT-4o vision judge. Returns accept/reject + score. Called automatically after edit_region and restyle.",
    error_modes: ["vision_api_failed"],
    input: verifyEditInput,
  },
  generate_video: {
    name: "generate_video",
    class: "generation" as ToolClass,
    latency: "60-180s",
    description:
      "Generate a video from a text prompt. Defaults to Wan 2.2 on Replicate. Kling 2.1 and Veo 3 are selectable for higher quality at higher cost.",
    streaming: "emits {stage: 'queued' | 'generating' | 'downloading', pct?}",
    error_modes: [
      "model_cold_start_timeout",
      "replicate_rate_limit",
      "content_policy_block",
    ],
    input: generateVideoInput,
  },
  edit_region: {
    name: "edit_region",
    class: "kard_editing" as ToolClass,
    latency: "60-180s",
    description:
      "Change a specific object or region (recolor, swap, remove, insert, background replace). Full KARD pipeline. Pixels outside the mask are preserved exactly. Auto-verifies and retries once.",
    streaming:
      "emits {stage: 'masking' | 'scene_graph' | 'keyframe_edit' | 'propagating' | 'verifying' | 'retrying' | 'compositing'}. scene_graph stage runs only for mode='insert' or 'replace_background'.",
    error_modes: [
      "mask_failed",
      "scene_graph_failed",
      "keyframe_edit_failed",
      "vace_failed",
      "verification_failed_after_retry",
    ],
    input: editRegionInput,
  },
  restyle: {
    name: "restyle",
    class: "kard_editing" as ToolClass,
    latency: "60-180s",
    description:
      "Apply a global stylistic transformation (cinematic, anime, claymation, film grain, etc.) via Runway Aleph. Full-frame v2v. Less precise than edit_region; use only for stylistic changes.",
    streaming: "emits {stage: 'submitting' | 'generating' | 'verifying'}",
    error_modes: ["aleph_api_failed", "verification_failed"],
    input: restyleInput,
  },
  trim: {
    name: "trim",
    class: "deterministic" as ToolClass,
    latency: "1-3s",
    description: "Trim a video to a time range.",
    error_modes: ["codec_unsupported"],
    input: trimInput,
  },
  change_speed: {
    name: "change_speed",
    class: "deterministic" as ToolClass,
    latency: "2-5s",
    description: "Speed up or slow down a video. Audio pitch preserved by default.",
    error_modes: ["codec_unsupported"],
    input: changeSpeedInput,
  },
  concat: {
    name: "concat",
    class: "deterministic" as ToolClass,
    latency: "2-5s",
    description:
      "Concatenate multiple videos in order. All must share aspect ratio and codec.",
    error_modes: ["codec_unsupported"],
    input: concatInput,
  },
  split: {
    name: "split",
    class: "deterministic" as ToolClass,
    latency: "1-3s",
    description: "Split a video at one or more timestamps.",
    error_modes: ["codec_unsupported"],
    input: splitInput,
  },
  add_captions: {
    name: "add_captions",
    class: "deterministic" as ToolClass,
    latency: "5-15s",
    description:
      "Burn in captions using a chosen style. Calls transcribe internally if transcript not cached.",
    error_modes: ["no_audio_track"],
    input: addCaptionsInput,
  },
  add_text_overlay: {
    name: "add_text_overlay",
    class: "deterministic" as ToolClass,
    latency: "2-5s",
    description: "Add a text overlay (hook, CTA, lower-third) with animation.",
    error_modes: [],
    input: addTextOverlayInput,
  },
  add_music: {
    name: "add_music",
    class: "deterministic" as ToolClass,
    latency: "3-8s",
    description:
      "Add background music from the royalty-free library, auto-ducked under voice.",
    error_modes: [],
    input: addMusicInput,
  },
  add_sfx: {
    name: "add_sfx",
    class: "deterministic" as ToolClass,
    latency: "2-4s",
    description: "Add a sound effect (whoosh, impact, sub_bass boom) at a timestamp.",
    error_modes: [],
    input: addSfxInput,
  },
  color_grade: {
    name: "color_grade",
    class: "deterministic" as ToolClass,
    latency: "2-5s",
    description: "Apply a LUT preset.",
    error_modes: [],
    input: colorGradeInput,
  },
  change_aspect_ratio: {
    name: "change_aspect_ratio",
    class: "deterministic" as ToolClass,
    latency: "3-10s (fast crop) or 30-60s (tracking reframe)",
    description:
      "Reframe to target aspect ratio. Tracking-aware reframe available for vertical repurposing.",
    error_modes: ["tracking_failed"],
    input: changeAspectRatioInput,
  },
  export_video: {
    name: "export_video",
    class: "deterministic" as ToolClass,
    latency: "3-10s",
    description: "Produce a download-ready MP4 or WebM at target format.",
    error_modes: [],
    input: exportVideoInput,
  },
} satisfies Record<string, ToolEntry>;

export type ToolName = keyof typeof TOOLS;

export const TOOL_NAMES = Object.keys(TOOLS) as ToolName[];

// OpenAI tool-use function schema.
export type OpenAIToolFunction = {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
};

export function toOpenAIToolSchemas(): OpenAIToolFunction[] {
  return TOOL_NAMES.map((name) => {
    const entry = TOOLS[name];
    const parameters = z.toJSONSchema(entry.input, { target: "draft-7" }) as Record<
      string,
      unknown
    >;
    // OpenAI strict mode drops `$schema` and extra roots.
    if ("$schema" in parameters) delete (parameters as Record<string, unknown>).$schema;
    return {
      type: "function" as const,
      function: {
        name: entry.name,
        description: entry.description,
        parameters,
      },
    };
  });
}
