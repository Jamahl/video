import { describe, expect, it } from "vitest";
import { makeFakeSupabase } from "@/test/fake-supabase";
import {
  createVideo,
  getVideo,
  listByProject,
  listChildren,
  setStorageKey,
  updateVideo,
} from "./videos";

describe("videos repo", () => {
  it("createVideo stores defaults for optional columns", async () => {
    const { client } = makeFakeSupabase();
    const row = await createVideo(
      {
        project_id: "p1",
        source_type: "generated",
        prompt: "hi",
      },
      { client },
    );
    expect(row.source_type).toBe("generated");
    expect(row.prompt).toBe("hi");
    expect(row.shot_metadata_json).toEqual({});
    expect(row.storage_key).toBeNull();
  });

  it("getVideo returns null when missing", async () => {
    const { client } = makeFakeSupabase();
    expect(await getVideo("nope", { client })).toBeNull();
  });

  it("listByProject sorts newest first and filters by project", async () => {
    const { client, table } = makeFakeSupabase();
    table("videos").seed({
      id: "v1",
      project_id: "p1",
      source_type: "upload",
      shot_metadata_json: {},
      created_at: "2026-04-01T00:00:00Z",
    });
    table("videos").seed({
      id: "v2",
      project_id: "p1",
      source_type: "generated",
      shot_metadata_json: {},
      created_at: "2026-04-05T00:00:00Z",
    });
    table("videos").seed({
      id: "v3",
      project_id: "p2",
      source_type: "upload",
      shot_metadata_json: {},
      created_at: "2026-04-10T00:00:00Z",
    });
    const rows = await listByProject("p1", { client });
    expect(rows.map((r) => r.id)).toEqual(["v2", "v1"]);
  });

  it("listChildren returns direct descendants only", async () => {
    const { client, table } = makeFakeSupabase();
    table("videos").seed({
      id: "parent",
      project_id: "p",
      source_type: "generated",
      shot_metadata_json: {},
      created_at: "2026-04-01T00:00:00Z",
      parent_id: null,
    });
    table("videos").seed({
      id: "child-a",
      project_id: "p",
      source_type: "derived",
      shot_metadata_json: {},
      created_at: "2026-04-02T00:00:00Z",
      parent_id: "parent",
    });
    table("videos").seed({
      id: "child-b",
      project_id: "p",
      source_type: "derived",
      shot_metadata_json: {},
      created_at: "2026-04-03T00:00:00Z",
      parent_id: "parent",
    });
    table("videos").seed({
      id: "unrelated",
      project_id: "p",
      source_type: "upload",
      shot_metadata_json: {},
      created_at: "2026-04-04T00:00:00Z",
      parent_id: null,
    });
    const kids = await listChildren("parent", { client });
    expect(kids.map((r) => r.id)).toEqual(["child-a", "child-b"]);
  });

  it("setStorageKey patches storage_key only", async () => {
    const { client, table } = makeFakeSupabase();
    table("videos").seed({
      id: "v1",
      project_id: "p1",
      source_type: "generated",
      shot_metadata_json: {},
      created_at: "2026-04-01T00:00:00Z",
      storage_key: null,
    });
    const updated = await setStorageKey("v1", "videos/p1/v1.mp4", { client });
    expect(updated.storage_key).toBe("videos/p1/v1.mp4");
  });

  it("updateVideo patches arbitrary fields", async () => {
    const { client, table } = makeFakeSupabase();
    table("videos").seed({
      id: "v1",
      project_id: "p1",
      source_type: "generated",
      shot_metadata_json: {},
      created_at: "2026-04-01T00:00:00Z",
      thumb_url: null,
      duration_s: null,
    });
    const updated = await updateVideo(
      "v1",
      { thumb_url: "t.jpg", duration_s: 3.5 },
      { client },
    );
    expect(updated.thumb_url).toBe("t.jpg");
    expect(updated.duration_s).toBe(3.5);
  });
});
