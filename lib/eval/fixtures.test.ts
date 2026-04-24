// EVAL-1 schema validation for fixtures/eval/*.json.
//
// Every file in fixtures/eval/ must parse as an EvalManifest. Per-class
// counts must meet PRD §11 Week-3/4 gate requirements
// (30 recolor + 10 remove + 10 insert = 50 clips total).
//
// The test title contains "eval" so `pnpm test --grep eval` scopes cleanly.

import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { describe, expect, it } from "vitest";

import {
  EDIT_CLASSES,
  EVAL_CLIP_TARGETS,
  evalManifestSchema,
  type EditClass,
  type EvalManifest,
} from "./types";

const FIXTURE_DIR = resolve(__dirname, "../../fixtures/eval");

function loadManifests(): Array<{ file: string; manifest: EvalManifest }> {
  const entries = readdirSync(FIXTURE_DIR).filter((f) => f.endsWith(".json"));
  return entries.map((file) => {
    const raw = readFileSync(join(FIXTURE_DIR, file), "utf8");
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      throw new Error(
        `fixtures/eval/${file} is not valid JSON: ${(err as Error).message}`,
      );
    }
    const result = evalManifestSchema.safeParse(parsed);
    if (!result.success) {
      const issues = result.error.issues
        .map((i) => `  ${i.path.join(".")}: ${i.message}`)
        .join("\n");
      throw new Error(
        `fixtures/eval/${file} failed schema validation:\n${issues}`,
      );
    }
    return { file, manifest: result.data };
  });
}

describe("eval fixtures — schema + coverage", () => {
  const manifests = loadManifests();
  const byClass = new Map<EditClass, number>();
  for (const { manifest } of manifests) {
    byClass.set(
      manifest.edit_class,
      (byClass.get(manifest.edit_class) ?? 0) + manifest.clips.length,
    );
  }

  it("loads at least one manifest per edit class", () => {
    for (const klass of EDIT_CLASSES) {
      expect(byClass.get(klass) ?? 0).toBeGreaterThan(0);
    }
  });

  it.each(EDIT_CLASSES.map((k) => [k]))(
    "meets PRD §11 clip-count target for %s",
    (klass) => {
      const target = EVAL_CLIP_TARGETS[klass as EditClass];
      const actual = byClass.get(klass as EditClass) ?? 0;
      expect(actual).toBeGreaterThanOrEqual(target);
    },
  );

  it("contains at least 50 clips total across all classes", () => {
    const total = [...byClass.values()].reduce((a, b) => a + b, 0);
    expect(total).toBeGreaterThanOrEqual(50);
  });

  it("assigns unique clip_id across every manifest", () => {
    const seen = new Set<string>();
    for (const { file, manifest } of manifests) {
      for (const clip of manifest.clips) {
        expect(
          seen.has(clip.clip_id),
          `duplicate clip_id in ${file}: ${clip.clip_id}`,
        ).toBe(false);
        seen.add(clip.clip_id);
      }
    }
  });

  it("assigns unique source_video_id across every manifest", () => {
    const seen = new Set<string>();
    for (const { file, manifest } of manifests) {
      for (const clip of manifest.clips) {
        expect(
          seen.has(clip.source_video_id),
          `duplicate source_video_id in ${file} @ ${clip.clip_id}: ${clip.source_video_id}`,
        ).toBe(false);
        seen.add(clip.source_video_id);
      }
    }
  });

  it("sets quality_score_threshold to the prototype target (0.8)", () => {
    for (const { manifest } of manifests) {
      for (const clip of manifest.clips) {
        expect(clip.quality_score_threshold).toBe(0.8);
      }
    }
  });

  it("rejects a fixture whose clip.edit_class disagrees with the manifest", () => {
    const bad = {
      edit_class: "recolor",
      clips: [
        {
          clip_id: "recolor-999",
          source_video_id: "00000000-0000-4000-8000-000000000999",
          edit_class: "remove",
          object_description: "x",
          instruction: "change something",
          preserve_region_description: "everything else",
          quality_score_threshold: 0.8,
        },
      ],
    };
    const res = evalManifestSchema.safeParse(bad);
    expect(res.success).toBe(false);
  });

  it("rejects a fixture with an invalid clip_id pattern", () => {
    const bad = {
      edit_class: "recolor",
      clips: [
        {
          clip_id: "foo_bar",
          source_video_id: "00000000-0000-4000-8000-000000000999",
          edit_class: "recolor",
          object_description: "x",
          instruction: "change x",
          preserve_region_description: "everything",
          quality_score_threshold: 0.8,
        },
      ],
    };
    const res = evalManifestSchema.safeParse(bad);
    expect(res.success).toBe(false);
  });
});
