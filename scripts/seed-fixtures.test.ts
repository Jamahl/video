import { describe, expect, it } from "vitest";
import { SAMPLE_ASSETS } from "@/lib/fixtures/sample-assets";
import {
  DEMO_PROJECT_ID,
  DEMO_PROJECT_NAME,
  buildPlan,
  resolveLocalSource,
} from "./seed-fixtures";

describe("seed-fixtures dry-run plan", () => {
  it("builds a plan with one entry per SAMPLE_ASSETS entry", () => {
    const plan = buildPlan();
    expect(plan.project.id).toBe(DEMO_PROJECT_ID);
    expect(plan.project.name).toBe(DEMO_PROJECT_NAME);
    expect(plan.uploads).toHaveLength(SAMPLE_ASSETS.length);
  });

  it("maps each asset to a fixtures:// storage key and supabase:// URI", () => {
    const plan = buildPlan();
    for (const u of plan.uploads) {
      expect(u.storageKey.startsWith("fixtures/")).toBe(true);
      expect(u.supabaseUri.startsWith("supabase://fixtures/")).toBe(true);
      expect(u.storageKey).toContain(u.asset.object_path);
      expect(u.supabaseUri).toContain(u.asset.object_path);
    }
  });

  it("resolveLocalSource falls back to intel-describe SMPTE bars when no direct file", () => {
    // The repo ships intel-describe/01_smpte_bars.mp4 as a tiny placeholder,
    // so resolveLocalSource should return a non-null path for every asset.
    for (const asset of SAMPLE_ASSETS) {
      const p = resolveLocalSource(asset);
      expect(p).not.toBeNull();
    }
  });
});
