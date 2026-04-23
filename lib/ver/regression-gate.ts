import "server-only";
import { z } from "zod";
import { scoreBatch, type ScoreBatchOptions, type ScoreBatchResult } from "@/lib/ver/quality-scorer";

// VER-3 — regression gate logic, broken out from the runner script so the
// parsing + threshold math stay unit-testable without firing live API calls.

const fixtureItemSchema = z.object({
  video_id: z.string().min(1),
  edit_description: z.string().min(1),
  parent_video_id: z.string().min(1).optional(),
  mask_id: z.string().min(1).optional(),
  label: z.string().min(1).optional(),
});

const fixtureFileSchema = z.object({
  min_pass_rate: z.number().min(0).max(1).default(0.8),
  items: z.array(fixtureItemSchema).default([]),
  // Passthrough fields allowed so evals/ver-fixtures.json can carry docs.
  $schema: z.string().optional(),
  notes: z.array(z.string()).optional(),
});

export type VerFixtureItem = z.infer<typeof fixtureItemSchema>;
export type VerFixtureFile = z.infer<typeof fixtureFileSchema>;

export type GateResult = {
  passed: boolean;
  min_pass_rate: number;
  batch: ScoreBatchResult;
};

export function loadFixtures(raw: string, source = "<inline>"): VerFixtureFile {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new Error(
      `ver-regression-gate: ${source} is not valid JSON: ${err instanceof Error ? err.message : err}`,
    );
  }
  const res = fixtureFileSchema.safeParse(parsed);
  if (!res.success) {
    throw new Error(
      `ver-regression-gate: ${source} failed schema: ${res.error.message}`,
    );
  }
  return res.data;
}

export async function runGate(
  fixtures: VerFixtureFile,
  opts: ScoreBatchOptions = {},
): Promise<GateResult> {
  const batch = await scoreBatch(
    fixtures.items.map((i) => ({
      video_id: i.video_id,
      edit_description: i.edit_description,
      parent_video_id: i.parent_video_id,
      mask_id: i.mask_id,
      label: i.label,
    })),
    opts,
  );
  const passed = batch.pass_rate >= fixtures.min_pass_rate;
  return { passed, min_pass_rate: fixtures.min_pass_rate, batch };
}
