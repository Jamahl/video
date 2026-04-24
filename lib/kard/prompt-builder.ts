// KARD-9 (+ hooks for KARD-10/11) — per-mode prompt rewriting.
//
// The user's raw instruction is optimised for natural language, not
// for Flux Kontext / Wan VACE prompting. Two modes need surgery:
//
//   remove             — user says "remove the cup". Flux Kontext +
//                        VACE both perform better on an explicit
//                        inpaint instruction that names the target
//                        and says "fill the masked region with the
//                        surrounding background". VACE inpaint
//                        behaviour keys off the prompt, not a flag
//                        on the Replicate model — so this is where
//                        the behavioural switch lives.
//   insert             — hand-off point for KARD-10; we keep the
//                        pass-through for now and let that task
//                        layer in placement / lighting cues.
//   replace_background — hand-off point for KARD-11.
//
// For recolor / swap / material we return the instruction verbatim
// — matches the KARD-7 behaviour that's already passing on the
// Week-3 gate runs.
//
// The verifier always receives the USER's original instruction —
// the GPT-4o judge's job is to check whether the user's request
// was satisfied, not whether our rewritten prompt was.

import "server-only";

import type { z } from "zod";
import type { editRegionInput } from "@/lib/tools/schemas";
import type { ExtractSceneGraphOutput } from "@/lib/sg/extract-scene-graph";

export type EditMode = z.infer<typeof editRegionInput>["mode"];

export type PipelinePrompts = {
  /** Prompt sent to Flux Kontext for the anchor-frame edit. */
  fluxPrompt: string;
  /** Prompt sent to Wan VACE for propagation. */
  vacePrompt: string;
  /** Prompt sent to the GPT-4o verifier — always the user's original text. */
  verifyPrompt: string;
};

export type BuildPromptsInput = {
  mode: EditMode;
  instruction: string;
  object_description: string;
  /** Scene graph — only used by insert / bg_replace branches. */
  sceneGraph?: ExtractSceneGraphOutput | null;
  /** Optional reference image the user provided for visual guidance. */
  referenceImageUrl?: string;
};

export function buildPipelinePrompts(input: BuildPromptsInput): PipelinePrompts {
  const { mode, instruction, object_description, sceneGraph, referenceImageUrl } = input;
  const user = instruction.trim();

  switch (mode) {
    case "remove": {
      const rewritten = buildRemovePrompt(user, object_description);
      return {
        fluxPrompt: rewritten,
        vacePrompt: rewritten,
        verifyPrompt: user,
      };
    }

    case "insert": {
      const rewritten = buildInsertPrompt(
        user,
        object_description,
        sceneGraph ?? null,
        referenceImageUrl,
      );
      return {
        fluxPrompt: rewritten,
        vacePrompt: rewritten,
        verifyPrompt: user,
      };
    }

    case "replace_background": {
      const rewritten = buildReplaceBackgroundPrompt(user, sceneGraph ?? null);
      return {
        fluxPrompt: rewritten,
        vacePrompt: rewritten,
        verifyPrompt: user,
      };
    }

    case "recolor":
    case "swap":
    default:
      return {
        fluxPrompt: user,
        vacePrompt: user,
        verifyPrompt: user,
      };
  }
}

/**
 * Build the Flux Kontext / VACE prompt for remove-object edits.
 *
 * Anatomy (kept short — long prompts confuse Kontext):
 *   1. "Remove {object_description}."
 *   2. Inpaint directive + background-preservation guarantee.
 *   3. Echo the user's own wording as a final qualifier when it
 *      adds information beyond the object name (e.g. "from the
 *      table"). Dropped when redundant with object_description.
 */
export function buildRemovePrompt(
  userInstruction: string,
  object_description: string,
): string {
  const cleanedObject = object_description.trim();
  const base =
    `Remove ${cleanedObject}. ` +
    `Seamlessly inpaint the masked region to match the surrounding background, ` +
    `preserving lighting, texture, and perspective. ` +
    `Keep everything outside the mask exactly as in the source.`;

  const userExtra = extractExtraDetail(userInstruction, cleanedObject);
  return userExtra ? `${base} ${userExtra}` : base;
}

/**
 * KARD-10 — Flux/VACE prompt for insert-class edits. Folds in scene
 * graph lighting + placement signals so Kontext reasons about the
 * correct depth order and shadow direction rather than floating the
 * inserted object like a sticker.
 *
 * Structure (short — Kontext follows tight prompts best):
 *   1. "Insert {user instruction}."
 *   2. Placement: "Place it at the masked region" + depth_order hint.
 *   3. Lighting: key direction + hardness + colour temperature.
 *   4. Preservation guarantee for outside-mask pixels.
 *   5. Optional: reference-image cue ("match the attached reference").
 */
export function buildInsertPrompt(
  userInstruction: string,
  object_description: string,
  sceneGraph: ExtractSceneGraphOutput | null,
  referenceImageUrl?: string,
): string {
  const core = `Insert ${userInstruction}. Place it at the masked region.`;

  const placement = sceneGraph
    ? ` Respect depth order: ${sceneGraph.recommended_placement.depth_order}. ` +
      `Scale relative to frame ≈ ${sceneGraph.recommended_placement.scale_relative_to_frame.toFixed(2)}.`
    : "";

  const lighting = sceneGraph
    ? ` Match scene lighting: ${sceneGraph.lighting.key_direction} key, ` +
      `${sceneGraph.lighting.hardness} shadows, color temperature ~${sceneGraph.lighting.color_temp_k}K.`
    : "";

  const preserve =
    " Keep everything outside the mask exactly as in the source — including camera motion, parallax, and surrounding pixels.";

  const referenceCue = referenceImageUrl
    ? " Match the visual style of the attached reference image."
    : "";

  // Nod to object_description when it adds information (e.g. "in the
  // empty space behind the tree"). The insert mask itself already
  // localises the edit, so this is belt-and-braces grounding.
  const contextCue =
    object_description.trim() && object_description.trim() !== userInstruction
      ? ` Context: the masked region is ${object_description.trim()}.`
      : "";

  return `${core}${placement}${lighting}${preserve}${referenceCue}${contextCue}`;
}

/**
 * KARD-11 — Flux/VACE prompt for replace_background edits. The mask
 * handed to Flux/VACE has already been INVERTED upstream (see
 * lib/kard/mask-ops.ts#invertMaskVideo), so inside-mask = background
 * pixels to regenerate, outside-mask = subject to preserve pixel-exact.
 * The prompt restates this to lock VACE's behaviour; a single scale
 * guidance isn't enough to stop it from leaking onto the subject.
 */
export function buildReplaceBackgroundPrompt(
  userInstruction: string,
  sceneGraph: ExtractSceneGraphOutput | null,
): string {
  const core = `${userInstruction}. Replace only the masked region — everything outside the mask is the subject and must stay pixel-identical to the source.`;

  const perspective = sceneGraph
    ? ` Match scene perspective: camera angle ${sceneGraph.camera.angle}, ` +
      `motion ${sceneGraph.camera.motion}. Horizon at ~${sceneGraph.ground_plane.y_horizon_px}px.`
    : "";

  const lighting = sceneGraph
    ? ` Light the new background with ${sceneGraph.lighting.key_direction} key light, ` +
      `${sceneGraph.lighting.hardness} shadows, ~${sceneGraph.lighting.color_temp_k}K. ` +
      `Cast shadows consistent with the subject's shadow direction.`
    : "";

  return `${core}${perspective}${lighting}`;
}

/**
 * Pull out user-supplied context ("from the table", "behind the tree")
 * that disambiguates the remove target. We heuristically strip the
 * leading verb + object-description echo so we don't duplicate
 * "Remove X" twice.
 */
export function extractExtraDetail(
  userInstruction: string,
  object_description: string,
): string {
  const lower = userInstruction.toLowerCase();
  const objLower = object_description.toLowerCase();
  // Very cheap extraction: if the instruction contains a preposition
  // tail after the object_description, keep it. Otherwise drop.
  const idx = lower.indexOf(objLower);
  if (idx < 0) return "";
  const tail = userInstruction.slice(idx + objLower.length).trim();
  if (!tail) return "";
  // Ignore tails that are just punctuation or conjunctions.
  if (/^[.,;:!?]+$/.test(tail)) return "";
  if (/^(and|or|,)\s/i.test(tail)) return "";
  // Capitalise the leading character for prompt cleanliness.
  const cap = tail.charAt(0).toUpperCase() + tail.slice(1);
  return cap.endsWith(".") ? cap : `${cap}.`;
}
