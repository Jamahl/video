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
};

export function buildPipelinePrompts(input: BuildPromptsInput): PipelinePrompts {
  const { mode, instruction, object_description } = input;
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

    case "recolor":
    case "swap":
    case "insert":
    case "replace_background":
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
