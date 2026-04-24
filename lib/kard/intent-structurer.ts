// KARD-1 — Intent structurer (PRD §E.3.1).
//
// Wraps prompts/intent-structurer.ts with a GPT call. Called inside
// edit_region (KARD-7) to turn the orchestrator's free-form instruction
// into a structured KARD edit spec. Output drives pipeline routing:
//   - edit_class selects the downstream mode (recolor / insertion / …).
//   - target_attribute / target_value feed the keyframe editor prompt.
//   - preserve_attributes become negative-space guidance + verifier hints.
//   - confidence + requires_reference trigger the clarifier fallback.
//
// The handler is deliberately thin — no retries, no caching, no repo
// access. Retry / cache policy lives one layer up in edit_region.

import "server-only";

import { openai } from "@/lib/clients/openai";
import {
  intentStructurerPrompt,
  type IntentStructurerContext,
} from "@/prompts/intent-structurer";

export type EditClass =
  | "color"
  | "material"
  | "identity_swap"
  | "removal"
  | "insertion"
  | "bg_replace";

export const EDIT_CLASSES: readonly EditClass[] = [
  "color",
  "material",
  "identity_swap",
  "removal",
  "insertion",
  "bg_replace",
];

export type EditIntent = {
  edit_class: EditClass;
  target_attribute: string;
  target_value: string;
  preserve_attributes: string[];
  confidence: number;
  requires_reference: boolean;
};

export const INTENT_STRUCTURER_MODEL = "gpt-4o-mini";

export class KardError extends Error {
  code: "intent_api_failed" | "intent_parse_failed";
  constructor(code: KardError["code"], message: string) {
    super(message);
    this.code = code;
    this.name = "KardError";
  }
}

export type IntentStructurerDeps = {
  /** Raw LLM call. Returns the model's JSON string (no parsing). */
  callLlm?: (prompt: string) => Promise<string>;
};

export async function structureIntent(
  ctx: IntentStructurerContext,
  deps: IntentStructurerDeps = {},
): Promise<EditIntent> {
  const call = deps.callLlm ?? defaultCallLlm;
  const prompt = intentStructurerPrompt(ctx);
  const raw = await call(prompt);
  return parseIntent(raw);
}

async function defaultCallLlm(prompt: string): Promise<string> {
  const client = openai();
  let resp;
  try {
    resp = await client.chat.completions.create({
      model: INTENT_STRUCTURER_MODEL,
      response_format: { type: "json_object" },
      temperature: 0,
      messages: [{ role: "user", content: prompt }],
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new KardError(
      "intent_api_failed",
      `intent structurer call failed: ${msg}`,
    );
  }
  const text = resp.choices[0]?.message?.content?.trim();
  if (!text) {
    throw new KardError(
      "intent_api_failed",
      "intent structurer returned empty content",
    );
  }
  return text;
}

/**
 * Strict JSON → EditIntent. Accepts synonyms for edit_class ("recolor",
 * "swap", etc.) and normalises to the canonical enum. Throws
 * `intent_parse_failed` if the class is unrecognised or JSON malformed.
 */
export function parseIntent(raw: string): EditIntent {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new KardError(
      "intent_parse_failed",
      `non-JSON response: ${raw.slice(0, 200)}`,
    );
  }
  if (!parsed || typeof parsed !== "object") {
    throw new KardError("intent_parse_failed", "non-object JSON");
  }
  const o = parsed as Record<string, unknown>;

  const edit_class = normaliseEditClass(o.edit_class);
  if (!edit_class) {
    throw new KardError(
      "intent_parse_failed",
      `invalid edit_class: ${String(o.edit_class)}`,
    );
  }

  const target_attribute =
    typeof o.target_attribute === "string" ? o.target_attribute.trim() : "";
  const target_value =
    typeof o.target_value === "string" ? o.target_value.trim() : "";

  const preserve_attributes = Array.isArray(o.preserve_attributes)
    ? o.preserve_attributes
        .filter((s): s is string => typeof s === "string")
        .map((s) => s.trim())
        .filter((s) => s.length > 0)
    : [];

  const confidenceRaw = o.confidence;
  const confidence =
    typeof confidenceRaw === "number" && Number.isFinite(confidenceRaw)
      ? clamp(confidenceRaw, 0, 1)
      : 0;

  const requires_reference =
    typeof o.requires_reference === "boolean" ? o.requires_reference : false;

  return {
    edit_class,
    target_attribute,
    target_value,
    preserve_attributes,
    confidence,
    requires_reference,
  };
}

// Canonical-class list per §E.3.1 plus a handful of synonyms a weaker model
// might return. Kept tight — the prompt already documents the enum; this is
// just a safety net against the common miswording.
const CLASS_SYNONYMS: Record<string, EditClass> = {
  color: "color",
  colour: "color",
  recolor: "color",
  recolour: "color",
  color_change: "color",
  material: "material",
  texture: "material",
  material_swap: "material",
  identity_swap: "identity_swap",
  swap: "identity_swap",
  object_swap: "identity_swap",
  replace_object: "identity_swap",
  removal: "removal",
  remove: "removal",
  remove_object: "removal",
  delete: "removal",
  insertion: "insertion",
  insert: "insertion",
  insert_object: "insertion",
  add: "insertion",
  bg_replace: "bg_replace",
  background_replace: "bg_replace",
  replace_background: "bg_replace",
  background: "bg_replace",
};

function normaliseEditClass(raw: unknown): EditClass | null {
  if (typeof raw !== "string") return null;
  const key = raw.trim().toLowerCase();
  return CLASS_SYNONYMS[key] ?? null;
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, n));
}
