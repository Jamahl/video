import { describe, expect, it } from "vitest";
import { makeFakeSupabase } from "@/test/fake-supabase";
import {
  createMask,
  findByHash,
  getMask,
  listByVideo,
  updateMask,
} from "./masks";

describe("masks repo", () => {
  it("createMask inserts with defaults (source=text)", async () => {
    const { client } = makeFakeSupabase();
    const row = await createMask(
      { video_id: "v1", object_description: "the cat", prompt_hash: "h1" },
      { client },
    );
    expect(row.source).toBe("text");
    expect(row.video_id).toBe("v1");
  });

  it("findByHash returns the most recent matching row", async () => {
    const { client, table } = makeFakeSupabase();
    table("masks").seed({
      id: "m-old",
      video_id: "v1",
      object_description: "x",
      prompt_hash: "h1",
      sam2_output_url: "u-old",
      quality_score: 0.5,
      coverage_frames: 10,
      source: "text",
      created_at: "2026-04-01T00:00:00Z",
    });
    table("masks").seed({
      id: "m-new",
      video_id: "v1",
      object_description: "x",
      prompt_hash: "h1",
      sam2_output_url: "u-new",
      quality_score: 0.9,
      coverage_frames: 12,
      source: "text",
      created_at: "2026-04-10T00:00:00Z",
    });
    const hit = await findByHash("v1", "h1", { client });
    expect(hit?.id).toBe("m-new");
  });

  it("findByHash returns null on cache miss", async () => {
    const { client } = makeFakeSupabase();
    expect(await findByHash("v1", "missing", { client })).toBeNull();
  });

  it("listByVideo returns newest first", async () => {
    const { client, table } = makeFakeSupabase();
    table("masks").seed({
      id: "m1",
      video_id: "v1",
      object_description: "a",
      prompt_hash: "h1",
      source: "text",
      created_at: "2026-04-01T00:00:00Z",
      sam2_output_url: null,
      quality_score: null,
      coverage_frames: null,
    });
    table("masks").seed({
      id: "m2",
      video_id: "v1",
      object_description: "b",
      prompt_hash: "h2",
      source: "point",
      created_at: "2026-04-10T00:00:00Z",
      sam2_output_url: null,
      quality_score: null,
      coverage_frames: null,
    });
    const rows = await listByVideo("v1", { client });
    expect(rows.map((r) => r.id)).toEqual(["m2", "m1"]);
  });

  it("updateMask patches score + sam2 url", async () => {
    const { client, table } = makeFakeSupabase();
    table("masks").seed({
      id: "m1",
      video_id: "v1",
      object_description: "x",
      prompt_hash: "h1",
      source: "text",
      created_at: "2026-04-01T00:00:00Z",
      sam2_output_url: null,
      quality_score: null,
      coverage_frames: null,
    });
    const updated = await updateMask(
      "m1",
      { sam2_output_url: "u", quality_score: 0.85 },
      { client },
    );
    expect(updated.sam2_output_url).toBe("u");
    expect(updated.quality_score).toBe(0.85);
  });

  it("getMask returns null when missing", async () => {
    const { client } = makeFakeSupabase();
    expect(await getMask("nope", { client })).toBeNull();
  });
});
