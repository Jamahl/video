import { describe, expect, it } from "vitest";
import { makeFakeSupabase } from "@/test/fake-supabase";
import {
  getVersionTree,
  listAncestors,
  listDescendants,
  MAX_TREE_DEPTH,
} from "./version-tree";

type Seed = {
  id: string;
  project_id?: string;
  parent_id?: string | null;
  source_type?: string;
  created_at?: string;
};

function seedVideos(table: (n: string) => { seed: (r: Record<string, unknown>) => void }, rows: Seed[]) {
  for (const r of rows) {
    table("videos").seed({
      id: r.id,
      project_id: r.project_id ?? "p1",
      parent_id: r.parent_id ?? null,
      source_type: r.source_type ?? "generated",
      shot_metadata_json: {},
      created_at: r.created_at ?? `2026-04-${String(rows.indexOf(r) + 1).padStart(2, "0")}T00:00:00Z`,
    });
  }
}

describe("version-tree repo", () => {
  it("listAncestors walks a 3-level chain root-first", async () => {
    const { client, table } = makeFakeSupabase();
    seedVideos(table, [
      { id: "root" },
      { id: "mid", parent_id: "root" },
      { id: "leaf", parent_id: "mid" },
    ]);
    const chain = await listAncestors("leaf", { client });
    expect(chain.map((r) => r.id)).toEqual(["root", "mid", "leaf"]);
  });

  it("listAncestors returns [self] when video has no parent", async () => {
    const { client, table } = makeFakeSupabase();
    seedVideos(table, [{ id: "lone" }]);
    const chain = await listAncestors("lone", { client });
    expect(chain.map((r) => r.id)).toEqual(["lone"]);
  });

  it("listAncestors returns [] for a missing video id", async () => {
    const { client } = makeFakeSupabase();
    expect(await listAncestors("nope", { client })).toEqual([]);
  });

  it("listDescendants walks a branching tree BFS, root first", async () => {
    const { client, table } = makeFakeSupabase();
    seedVideos(table, [
      { id: "root" },
      { id: "a", parent_id: "root" },
      { id: "b", parent_id: "root" },
      { id: "a1", parent_id: "a" },
      { id: "a2", parent_id: "a" },
      { id: "b1", parent_id: "b" },
      { id: "unrelated" },
    ]);
    const subtree = await listDescendants("root", { client });
    const ids = subtree.map((r) => r.id);
    expect(ids[0]).toBe("root");
    expect(ids).toEqual(expect.arrayContaining(["root", "a", "b", "a1", "a2", "b1"]));
    expect(ids).not.toContain("unrelated");
    // BFS: depth-1 comes before depth-2
    expect(ids.indexOf("a")).toBeLessThan(ids.indexOf("a1"));
    expect(ids.indexOf("b")).toBeLessThan(ids.indexOf("b1"));
  });

  it("listDescendants returns [self] when video has no children", async () => {
    const { client, table } = makeFakeSupabase();
    seedVideos(table, [{ id: "lone" }]);
    const subtree = await listDescendants("lone", { client });
    expect(subtree.map((r) => r.id)).toEqual(["lone"]);
  });

  it("listDescendants returns [] for a missing video id", async () => {
    const { client } = makeFakeSupabase();
    expect(await listDescendants("nope", { client })).toEqual([]);
  });

  it("listDescendants is cycle-safe (no runaway loop on a parent_id cycle)", async () => {
    const { client, table } = makeFakeSupabase();
    // Force a cycle: a -> b -> a. Should not hang; set() de-dupes then frontier empties.
    seedVideos(table, [
      { id: "a", parent_id: "b" },
      { id: "b", parent_id: "a" },
    ]);
    const sub = await listDescendants("a", { client });
    const ids = sub.map((r) => r.id);
    expect(ids).toContain("a");
    expect(ids).toContain("b");
    expect(ids.length).toBe(2);
  });

  it("listAncestors throws on cycle", async () => {
    const { client, table } = makeFakeSupabase();
    seedVideos(table, [
      { id: "a", parent_id: "b" },
      { id: "b", parent_id: "a" },
    ]);
    await expect(listAncestors("a", { client })).rejects.toThrow(/cycle detected/);
  });

  it("getVersionTree returns nodes keyed by id with direct-child ids", async () => {
    const { client, table } = makeFakeSupabase();
    seedVideos(table, [
      { id: "root", project_id: "p1" },
      { id: "a", project_id: "p1", parent_id: "root" },
      { id: "b", project_id: "p1", parent_id: "root" },
      { id: "a1", project_id: "p1", parent_id: "a" },
      { id: "other", project_id: "p2" },
    ]);
    const tree = await getVersionTree("p1", { client });
    expect(tree.roots).toEqual(["root"]);
    expect(Object.keys(tree.nodes).sort()).toEqual(["a", "a1", "b", "root"]);
    expect(tree.nodes.root.children.sort()).toEqual(["a", "b"]);
    expect(tree.nodes.a.children).toEqual(["a1"]);
    expect(tree.nodes.b.children).toEqual([]);
    expect(tree.nodes.a1.children).toEqual([]);
  });

  it("getVersionTree treats nodes whose parent is outside the project as roots", async () => {
    const { client, table } = makeFakeSupabase();
    seedVideos(table, [
      { id: "orphan", project_id: "p1", parent_id: "off-project" },
      { id: "standalone", project_id: "p1" },
    ]);
    const tree = await getVersionTree("p1", { client });
    expect(tree.roots.sort()).toEqual(["orphan", "standalone"]);
  });

  it("MAX_TREE_DEPTH is a finite safety cap", () => {
    expect(MAX_TREE_DEPTH).toBeGreaterThan(0);
    expect(Number.isFinite(MAX_TREE_DEPTH)).toBe(true);
  });
});
