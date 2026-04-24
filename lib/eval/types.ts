// EVAL-1 — schema for the frozen eval set at fixtures/eval/*.json.
//
// Consumers:
//   - EVAL-2 runner: loads each file, runs the target tool, scores output.
//   - EVAL-3 dashboard: rolls up first-attempt % / post-retry % per class.
//   - EVAL-5/6 gates: use this set for the Week-3 recolor + Week-4 all-modes
//     gates. Numbers in docs/gates/*.md reference clip_id.
//
// Shape is frozen at EVAL-1. Additive changes only (new optional fields);
// any field rename requires a migration of every fixture file.

import { z } from "zod";

export const EDIT_CLASSES = ["recolor", "remove", "insert"] as const;
export type EditClass = (typeof EDIT_CLASSES)[number];

export const evalClipSchema = z
  .object({
    /** Stable human-readable id — file-scope unique. `<edit_class>-<NNN>`. */
    clip_id: z
      .string()
      .min(3)
      .regex(/^(recolor|remove|insert)-\d{3}$/),
    /** UUID of the source video row. Eval harness resolves playback URL. */
    source_video_id: z.string().uuid(),
    edit_class: z.enum(EDIT_CLASSES),
    /** Subject Florence-2 + SAM2 must select. Prompt-like. */
    object_description: z.string().min(2),
    /** User-facing instruction that drives intent-structurer (KARD-1). */
    instruction: z.string().min(5),
    /** Region that must remain untouched — used by verify_edit + SSIM. */
    preserve_region_description: z.string().min(2),
    /** Minimum `mask_object.quality_score` for the clip to count as passing. */
    quality_score_threshold: z.number().min(0).max(1),
    /** Optional human notes — not graded, just context for triage. */
    notes: z.string().optional(),
  })
  .strict();

export type EvalClipFixture = z.infer<typeof evalClipSchema>;

export const evalManifestSchema = z
  .object({
    edit_class: z.enum(EDIT_CLASSES),
    clips: z.array(evalClipSchema).min(1),
  })
  .strict()
  .refine(
    (m) => m.clips.every((c) => c.edit_class === m.edit_class),
    { message: "every clip.edit_class must match manifest.edit_class" },
  );

export type EvalManifest = z.infer<typeof evalManifestSchema>;

/** PRD §11 — Week-3 recolor gate + Week-4 all-modes gate targets per class. */
export const EVAL_CLIP_TARGETS: Record<EditClass, number> = {
  recolor: 30,
  remove: 10,
  insert: 10,
};
