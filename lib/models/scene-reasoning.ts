import "server-only";
import { z } from "zod";
import type {
  ChatCompletionContentPart,
  ChatCompletionCreateParamsNonStreaming,
  ChatCompletionMessageParam,
} from "openai/resources/chat/completions";

import { openai } from "@/lib/clients/openai";

// Minimal structural shape we need from the OpenAI client — lets unit tests
// inject a tiny fake without reimplementing the full OpenAI interface.
export type SceneReasoningChatClient = {
  chat: {
    completions: {
      create: (
        req: ChatCompletionCreateParamsNonStreaming,
      ) => Promise<{
        choices: Array<{ message: { content: string | null } }>;
      }>;
    };
  };
};

// ----- Prompt -----------------------------------------------------------

// Kept local to the SG track: prompts/ is a frozen ORC-owned surface per
// docs/contracts-frozen.md / AGENT_GUIDE §7. If a prompt registry is added
// later, this can be lifted out with a handoff.

export type SceneReasoningPromptContext = {
  n_frames: number;
  proposed_object?: string;
};

export function sceneReasoningPrompt(ctx: SceneReasoningPromptContext): string {
  const hasObject = Boolean(ctx.proposed_object && ctx.proposed_object.trim());
  const objectLine = hasObject
    ? `You will also be asked to recommend where to place "${ctx.proposed_object}" in the frame so it looks physically plausible.`
    : `No object is proposed for insertion. Use a neutral center placement (x_pct=50, y_pct=50, depth_order="mid-foreground", scale_relative_to_frame=0.3).`;

  return `You are a vision system extracting a structured scene graph from ${ctx.n_frames} sampled frames of a single short video clip.

Return strict JSON matching the schema exactly. Describe only what the frames show — do not invent detail or speculate about off-screen context.

Fields to infer:

1. camera.motion — the dominant camera behavior across the frames.
   Pick one of: static, pan, tilt, dolly, handheld, unknown.
2. camera.angle — the vertical angle of the camera relative to the subject.
   Pick one of: eye, low, high, unknown.
3. lighting.key_direction — where the dominant key light appears to originate.
   Pick one of: upper-left, upper-right, upper-center, left, right, center,
   lower-left, lower-right, lower-center, ambient, unknown.
4. lighting.color_temp_k — estimated color temperature of the key light in Kelvin.
   Integer in [1500, 12000]. Warm tungsten ≈ 3200, daylight ≈ 5600, cool shade ≈ 7000.
5. lighting.hardness — whether shadows are hard-edged or soft.
   Pick one of: soft, hard, unknown.
6. lighting.shadow_offset_px — the [dx, dy] in pixels that a shadow would land
   relative to its source, assuming a frame height of ~720 px. Positive x = right,
   positive y = down. Integers. Use [0, 0] if lighting is ambient.
7. recommended_placement.x_pct / y_pct — proposed placement in percent of the
   frame (0 = left/top, 100 = right/bottom).
8. recommended_placement.depth_order — pick one of: foreground, mid-foreground,
   mid-background, background.
9. recommended_placement.scale_relative_to_frame — size of the placed object as
   a fraction of the frame's shorter side. Number in [0, 1].

${objectLine}

If you are genuinely unable to infer a categorical field from the frames, emit "unknown" for the enum fields that allow it. Never emit free-form strings outside the allowed enums.`;
}

// SG-2 pinned model. gpt-4o supports vision + structured-output JSON schemas.
// Bump requires re-running the SG-2 fixture eval to re-confirm ≥7/10 lighting agreement.
export const SCENE_REASONING_MODEL = "gpt-5.4-2026-03-05";

// ----- Zod schema (runtime validation) ----------------------------------

const CAMERA_MOTIONS = [
  "static",
  "pan",
  "tilt",
  "dolly",
  "handheld",
  "unknown",
] as const;
const CAMERA_ANGLES = ["eye", "low", "high", "unknown"] as const;
const LIGHTING_DIRECTIONS = [
  "upper-left",
  "upper-right",
  "upper-center",
  "left",
  "right",
  "center",
  "lower-left",
  "lower-right",
  "lower-center",
  "ambient",
  "unknown",
] as const;
const LIGHTING_HARDNESS = ["soft", "hard", "unknown"] as const;
const DEPTH_ORDERS = [
  "foreground",
  "mid-foreground",
  "mid-background",
  "background",
] as const;

export const cameraSchema = z.object({
  motion: z.enum(CAMERA_MOTIONS),
  angle: z.enum(CAMERA_ANGLES),
});

export const lightingSchema = z.object({
  key_direction: z.enum(LIGHTING_DIRECTIONS),
  color_temp_k: z.number().int().min(1500).max(12000),
  hardness: z.enum(LIGHTING_HARDNESS),
  shadow_offset_px: z.tuple([z.number().int(), z.number().int()]),
});

export const recommendedPlacementSchema = z.object({
  x_pct: z.number().min(0).max(100),
  y_pct: z.number().min(0).max(100),
  depth_order: z.enum(DEPTH_ORDERS),
  scale_relative_to_frame: z.number().min(0).max(1),
});

export const sceneReasoningSchema = z.object({
  camera: cameraSchema,
  lighting: lightingSchema,
  recommended_placement: recommendedPlacementSchema,
});

export type Camera = z.infer<typeof cameraSchema>;
export type Lighting = z.infer<typeof lightingSchema>;
export type RecommendedPlacement = z.infer<typeof recommendedPlacementSchema>;
export type SceneReasoning = z.infer<typeof sceneReasoningSchema>;

// ----- JSON schema sent to OpenAI (strict mode) -------------------------

// Hand-written because OpenAI strict mode needs every property in `required`,
// `additionalProperties: false` everywhere, tuple → prefixItems + minItems/maxItems,
// and no `default` / no top-level `$schema`.
export const SCENE_REASONING_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["camera", "lighting", "recommended_placement"],
  properties: {
    camera: {
      type: "object",
      additionalProperties: false,
      required: ["motion", "angle"],
      properties: {
        motion: { type: "string", enum: [...CAMERA_MOTIONS] },
        angle: { type: "string", enum: [...CAMERA_ANGLES] },
      },
    },
    lighting: {
      type: "object",
      additionalProperties: false,
      required: ["key_direction", "color_temp_k", "hardness", "shadow_offset_px"],
      properties: {
        key_direction: { type: "string", enum: [...LIGHTING_DIRECTIONS] },
        color_temp_k: { type: "integer", minimum: 1500, maximum: 12000 },
        hardness: { type: "string", enum: [...LIGHTING_HARDNESS] },
        shadow_offset_px: {
          type: "array",
          prefixItems: [{ type: "integer" }, { type: "integer" }],
          items: false,
          minItems: 2,
          maxItems: 2,
        },
      },
    },
    recommended_placement: {
      type: "object",
      additionalProperties: false,
      required: ["x_pct", "y_pct", "depth_order", "scale_relative_to_frame"],
      properties: {
        x_pct: { type: "number", minimum: 0, maximum: 100 },
        y_pct: { type: "number", minimum: 0, maximum: 100 },
        depth_order: { type: "string", enum: [...DEPTH_ORDERS] },
        scale_relative_to_frame: { type: "number", minimum: 0, maximum: 1 },
      },
    },
  },
} as const;

// ----- Runner -----------------------------------------------------------

export type SceneReasoningInput = {
  frameUrls: string[];
  proposedObject?: string;
};

export type SceneReasoningResult = {
  reasoning: SceneReasoning;
  model: typeof SCENE_REASONING_MODEL;
  rawJson: string;
};

export type SceneReasoningDeps = {
  client?: SceneReasoningChatClient;
  /** Image detail level sent to GPT-4o vision. "low" keeps token cost flat. */
  detail?: "low" | "high" | "auto";
  temperature?: number;
};

export class SceneReasoningError extends Error {
  readonly code = "vision_api_failed";
  constructor(message: string, readonly cause?: unknown) {
    super(message);
    this.name = "SceneReasoningError";
  }
}

export async function runSceneReasoning(
  { frameUrls, proposedObject }: SceneReasoningInput,
  deps: SceneReasoningDeps = {},
): Promise<SceneReasoningResult> {
  if (!frameUrls || frameUrls.length === 0) {
    throw new SceneReasoningError("frameUrls is empty");
  }

  const client = deps.client ?? openai();
  const detail = deps.detail ?? "low";
  const temperature = deps.temperature ?? 0.2;

  const system = sceneReasoningPrompt({
    n_frames: frameUrls.length,
    proposed_object: proposedObject,
  });

  const userContent: ChatCompletionContentPart[] = [
    {
      type: "text",
      text: proposedObject
        ? `Propose placement for the object: "${proposedObject}". Return the scene reasoning JSON.`
        : "No object to place. Return the scene reasoning JSON.",
    },
    ...frameUrls.map(
      (url): ChatCompletionContentPart => ({
        type: "image_url",
        image_url: { url, detail },
      }),
    ),
  ];

  const messages: ChatCompletionMessageParam[] = [
    { role: "system", content: system },
    { role: "user", content: userContent },
  ];

  let resp;
  try {
    resp = await client.chat.completions.create({
      model: SCENE_REASONING_MODEL,
      messages,
      temperature,
      response_format: {
        type: "json_schema",
        json_schema: {
          name: "scene_reasoning",
          strict: true,
          schema: SCENE_REASONING_JSON_SCHEMA as unknown as {
            [key: string]: unknown;
          },
        },
      },
    });
  } catch (err) {
    throw new SceneReasoningError("openai chat.completions.create failed", err);
  }

  const raw = resp.choices?.[0]?.message?.content ?? "";
  if (!raw || typeof raw !== "string") {
    throw new SceneReasoningError("openai returned empty content");
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new SceneReasoningError("openai returned non-JSON content", err);
  }

  const validated = sceneReasoningSchema.safeParse(parsed);
  if (!validated.success) {
    throw new SceneReasoningError(
      `openai output failed schema validation: ${validated.error.message}`,
      validated.error,
    );
  }

  return {
    reasoning: validated.data,
    model: SCENE_REASONING_MODEL,
    rawJson: raw,
  };
}
