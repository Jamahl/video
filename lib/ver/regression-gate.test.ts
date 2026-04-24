import { describe, it, expect, vi } from "vitest";
import { loadFixtures, runGate } from "./regression-gate";
import type { VerifyEditOutput } from "@/lib/tools/verify-edit";

function repoFor(ids: Record<string, string | null>) {
  return {
    getById: vi.fn(async (id: string) => ({
      id,
      parent_id: ids[id] ?? null,
      project_id: "p",
      source_type: "generated",
      prompt: null,
      video_url: null,
      thumb_url: null,
      storage_key: null,
      duration_s: null,
      aspect_ratio: null,
      shot_metadata_json: {},
      subject_lora_url: null,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    })) as unknown as (id: string) => Promise<never>,
    getPlaybackUrl: vi.fn(async () => "http://playback"),
    readShotMetadataCache: vi.fn(() => undefined),
    writeShotMetadataCache: vi.fn(async () => undefined),
    setShots: vi.fn(async () => undefined),
  };
}

describe("loadFixtures", () => {
  it("parses a valid manifest and applies defaults", () => {
    const f = loadFixtures(
      JSON.stringify({
        items: [{ video_id: "v1", edit_description: "make it red" }],
      }),
    );
    expect(f.min_pass_rate).toBe(0.8);
    expect(f.items).toHaveLength(1);
    expect(f.items[0].edit_description).toBe("make it red");
  });

  it("allows notes/$schema passthrough", () => {
    const f = loadFixtures(
      JSON.stringify({
        $schema: "docs",
        notes: ["line 1", "line 2"],
        items: [],
      }),
    );
    expect(f.notes).toEqual(["line 1", "line 2"]);
  });

  it("rejects invalid JSON", () => {
    expect(() => loadFixtures("not json")).toThrow(/not valid JSON/);
  });

  it("rejects items missing required fields", () => {
    expect(() =>
      loadFixtures(JSON.stringify({ items: [{ video_id: "v1" }] })),
    ).toThrow(/failed schema/);
  });

  it("rejects min_pass_rate outside [0,1]", () => {
    expect(() => loadFixtures(JSON.stringify({ min_pass_rate: 1.5 }))).toThrow(
      /failed schema/,
    );
  });
});

describe("runGate", () => {
  it("returns passed=true when pass_rate ≥ min_pass_rate", async () => {
    const fixtures = loadFixtures(
      JSON.stringify({
        min_pass_rate: 0.8,
        items: [
          { video_id: "v1", edit_description: "a" },
          { video_id: "v2", edit_description: "b" },
          { video_id: "v3", edit_description: "c" },
          { video_id: "v4", edit_description: "d" },
          { video_id: "v5", edit_description: "e" },
        ],
      }),
    );
    const repo = repoFor({ v1: "p1", v2: "p2", v3: "p3", v4: "p4", v5: "p5" });
    const verdicts: VerifyEditOutput[] = [
      { verdict: "pass", score: 5, notes: "" },
      { verdict: "pass", score: 5, notes: "" },
      { verdict: "pass", score: 4, notes: "" },
      { verdict: "pass", score: 4, notes: "" },
      { verdict: "fail", score: 2, notes: "bad" },
    ];
    const verify = vi.fn(async () => verdicts.shift()!);
    const res = await runGate(fixtures, { repo, verify });
    expect(res.batch.pass_rate).toBe(0.8);
    expect(res.passed).toBe(true);
  });

  it("returns passed=false when pass_rate < min_pass_rate", async () => {
    const fixtures = loadFixtures(
      JSON.stringify({
        min_pass_rate: 0.8,
        items: [
          { video_id: "v1", edit_description: "a" },
          { video_id: "v2", edit_description: "b" },
        ],
      }),
    );
    const repo = repoFor({ v1: "p1", v2: "p2" });
    const verify = vi
      .fn()
      .mockResolvedValueOnce({ verdict: "pass", score: 5, notes: "" })
      .mockResolvedValueOnce({ verdict: "fail", score: 2, notes: "" });
    const res = await runGate(fixtures, { repo, verify });
    expect(res.batch.pass_rate).toBe(0.5);
    expect(res.passed).toBe(false);
  });

  it("empty fixture set → pass_rate=0 and passed=false when min>0", async () => {
    const fixtures = loadFixtures(JSON.stringify({ min_pass_rate: 0.8, items: [] }));
    const res = await runGate(fixtures, { repo: repoFor({}), verify: vi.fn() });
    expect(res.passed).toBe(false);
    expect(res.batch.items).toHaveLength(0);
  });

  it("min_pass_rate=0 → always passes", async () => {
    const fixtures = loadFixtures(JSON.stringify({ min_pass_rate: 0, items: [] }));
    const res = await runGate(fixtures, { repo: repoFor({}), verify: vi.fn() });
    expect(res.passed).toBe(true);
  });
});
