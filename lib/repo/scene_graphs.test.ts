import { describe, expect, it } from "vitest";
import { makeFakeSupabase } from "@/test/fake-supabase";
import {
  createSceneGraph,
  getLatestForVideo,
  getSceneGraph,
  updateSceneGraph,
} from "./scene_graphs";

describe("scene_graphs repo", () => {
  it("createSceneGraph defaults json columns to {}", async () => {
    const { client } = makeFakeSupabase();
    const row = await createSceneGraph({ video_id: "v1" }, { client });
    expect(row.camera_json).toEqual({});
    expect(row.ground_plane_json).toEqual({});
    expect(row.lighting_json).toEqual({});
    expect(row.recommended_placement_json).toBeNull();
  });

  it("getLatestForVideo returns the newest row when multiple exist", async () => {
    const { client, table } = makeFakeSupabase();
    table("scene_graphs").seed({
      id: "old",
      video_id: "v1",
      camera_json: {},
      ground_plane_json: {},
      lighting_json: {},
      recommended_placement_json: null,
      depth_map_url: null,
      created_at: "2026-04-01T00:00:00Z",
    });
    table("scene_graphs").seed({
      id: "new",
      video_id: "v1",
      camera_json: { fov: 50 },
      ground_plane_json: {},
      lighting_json: {},
      recommended_placement_json: null,
      depth_map_url: null,
      created_at: "2026-04-10T00:00:00Z",
    });
    const latest = await getLatestForVideo("v1", { client });
    expect(latest?.id).toBe("new");
  });

  it("getLatestForVideo returns null when none exist", async () => {
    const { client } = makeFakeSupabase();
    expect(await getLatestForVideo("v1", { client })).toBeNull();
  });

  it("updateSceneGraph patches recommended_placement_json", async () => {
    const { client, table } = makeFakeSupabase();
    table("scene_graphs").seed({
      id: "g1",
      video_id: "v1",
      camera_json: {},
      ground_plane_json: {},
      lighting_json: {},
      recommended_placement_json: null,
      depth_map_url: null,
      created_at: "2026-04-01T00:00:00Z",
    });
    const placement = { anchor: [0.5, 0.5] };
    const updated = await updateSceneGraph(
      "g1",
      { recommended_placement_json: placement },
      { client },
    );
    expect(updated.recommended_placement_json).toEqual(placement);
  });

  it("getSceneGraph returns null when missing", async () => {
    const { client } = makeFakeSupabase();
    expect(await getSceneGraph("nope", { client })).toBeNull();
  });
});
