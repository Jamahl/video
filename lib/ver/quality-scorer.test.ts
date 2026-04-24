import { describe, it, expect, vi } from "vitest";
import { aggregate, scoreBatch, scoreVideo } from "./quality-scorer";
import type { VerifyEditOutput } from "@/lib/tools/verify-edit";

function fakeRow(id: string, parent_id: string | null) {
  return {
    id,
    parent_id,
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
    // Cast-friendly — tests only read parent_id.
  } as unknown as Parameters<
    Parameters<typeof scoreBatch>[1] extends { repo?: infer R }
      ? R extends { getById: (id: string) => Promise<infer X> }
        ? (x: X) => void
        : never
      : never
  >[0];
}

function makeRepo(rows: Record<string, { parent_id: string | null }>) {
  return {
    getById: vi.fn(async (id: string) => {
      const r = rows[id];
      if (!r) throw new Error(`not found: ${id}`);
      return fakeRow(id, r.parent_id);
    }),
    getPlaybackUrl: vi.fn(async () => "http://playback"),
    readShotMetadataCache: vi.fn(() => undefined),
    writeShotMetadataCache: vi.fn(async () => undefined),
    setShots: vi.fn(async () => undefined),
  };
}

describe("aggregate", () => {
  it("counts pass/fail/error and computes pass_rate excluding errors", () => {
    const agg = aggregate([
      { ok: true, input: { video_id: "v1", edit_description: "" }, parent_video_id: "p1", result: { verdict: "pass", score: 5, notes: "" }, latency_ms: 100 },
      { ok: true, input: { video_id: "v2", edit_description: "" }, parent_video_id: "p2", result: { verdict: "pass", score: 4, notes: "" }, latency_ms: 200 },
      { ok: true, input: { video_id: "v3", edit_description: "" }, parent_video_id: "p3", result: { verdict: "fail", score: 2, notes: "" }, latency_ms: 150 },
      { ok: false, input: { video_id: "v4", edit_description: "" }, parent_video_id: null, error: "boom", latency_ms: 50 },
    ]);
    expect(agg.pass_count).toBe(2);
    expect(agg.fail_count).toBe(1);
    expect(agg.error_count).toBe(1);
    expect(agg.pass_rate).toBeCloseTo(2 / 3, 6);
    expect(agg.mean_score).toBeCloseTo((5 + 4 + 2) / 3, 6);
    expect(agg.total_latency_ms).toBe(500);
  });

  it("pass_rate is 0 when all items error", () => {
    const agg = aggregate([
      { ok: false, input: { video_id: "v1", edit_description: "" }, parent_video_id: null, error: "x", latency_ms: 10 },
    ]);
    expect(agg.pass_rate).toBe(0);
    expect(agg.mean_score).toBe(0);
  });
});

describe("scoreBatch", () => {
  it("resolves parent_id from repo and passes it to verify_edit", async () => {
    const repo = makeRepo({ v1: { parent_id: "p1" } });
    const verify = vi.fn(
      async (): Promise<VerifyEditOutput> => ({ verdict: "pass", score: 5, notes: "ok" }),
    );
    const res = await scoreBatch(
      [{ video_id: "v1", edit_description: "make it blue" }],
      { repo, verify },
    );
    expect(repo.getById).toHaveBeenCalledWith("v1");
    expect(verify).toHaveBeenCalledWith(
      {
        edited_video_id: "v1",
        parent_video_id: "p1",
        instruction: "make it blue",
        mask_id: undefined,
      },
      expect.objectContaining({ repo }),
    );
    expect(res.pass_count).toBe(1);
    expect(res.pass_rate).toBe(1);
    expect(res.items[0].ok).toBe(true);
  });

  it("skips repo lookup when parent_video_id is supplied inline", async () => {
    const repo = makeRepo({});
    const verify = vi.fn(
      async (): Promise<VerifyEditOutput> => ({ verdict: "pass", score: 4, notes: "" }),
    );
    const res = await scoreBatch(
      [{ video_id: "v1", parent_video_id: "pX", edit_description: "x" }],
      { repo, verify },
    );
    expect(repo.getById).not.toHaveBeenCalled();
    expect(verify).toHaveBeenCalledWith(
      expect.objectContaining({ parent_video_id: "pX" }),
      expect.anything(),
    );
    expect(res.pass_count).toBe(1);
  });

  it("captures per-item errors without aborting the batch", async () => {
    const repo = makeRepo({ v1: { parent_id: "p1" }, v2: { parent_id: "p2" } });
    const verify = vi
      .fn<(raw: unknown) => Promise<VerifyEditOutput>>()
      .mockImplementationOnce(async () => {
        throw new Error("vision api down");
      })
      .mockImplementationOnce(async () => ({ verdict: "fail", score: 2, notes: "bad" }));
    const res = await scoreBatch(
      [
        { video_id: "v1", edit_description: "a" },
        { video_id: "v2", edit_description: "b" },
      ],
      { repo, verify },
    );
    expect(res.error_count).toBe(1);
    expect(res.fail_count).toBe(1);
    expect(res.pass_rate).toBe(0);
    const [a, b] = res.items;
    expect(a.ok).toBe(false);
    if (!a.ok) expect(a.error).toMatch(/vision api down/);
    expect(b.ok).toBe(true);
  });

  it("throws inside item when video has no parent", async () => {
    const repo = makeRepo({ orphan: { parent_id: null } });
    const verify = vi.fn();
    const res = await scoreBatch(
      [{ video_id: "orphan", edit_description: "x" }],
      { repo, verify },
    );
    expect(verify).not.toHaveBeenCalled();
    expect(res.items[0].ok).toBe(false);
    if (!res.items[0].ok) expect(res.items[0].error).toMatch(/no parent_id/);
  });

  it("runs items in concurrency-sized waves", async () => {
    const repo = makeRepo({
      v1: { parent_id: "p1" },
      v2: { parent_id: "p2" },
      v3: { parent_id: "p3" },
      v4: { parent_id: "p4" },
    });
    let inflight = 0;
    let maxInflight = 0;
    const verify = vi.fn(async (): Promise<VerifyEditOutput> => {
      inflight++;
      maxInflight = Math.max(maxInflight, inflight);
      await new Promise((r) => setTimeout(r, 10));
      inflight--;
      return { verdict: "pass", score: 4, notes: "" };
    });
    await scoreBatch(
      [
        { video_id: "v1", edit_description: "a" },
        { video_id: "v2", edit_description: "b" },
        { video_id: "v3", edit_description: "c" },
        { video_id: "v4", edit_description: "d" },
      ],
      { repo, verify, concurrency: 2 },
    );
    expect(maxInflight).toBe(2);
  });
});

describe("scoreVideo", () => {
  it("delegates to scoreBatch with a single item", async () => {
    const repo = makeRepo({ v1: { parent_id: "p1" } });
    const verify = vi.fn(
      async (): Promise<VerifyEditOutput> => ({ verdict: "pass", score: 5, notes: "" }),
    );
    const res = await scoreVideo("v1", "make it red", { repo, verify });
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.result.score).toBe(5);
    expect(verify).toHaveBeenCalledTimes(1);
  });
});
