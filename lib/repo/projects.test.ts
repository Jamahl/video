import { describe, expect, it } from "vitest";
import { makeFakeSupabase } from "@/test/fake-supabase";
import {
  archiveProject,
  createProject,
  getProject,
  listProjects,
  renameProject,
} from "./projects";

describe("projects repo", () => {
  it("createProject inserts and returns the row", async () => {
    const { client, table } = makeFakeSupabase();
    const row = await createProject({ name: "demo" }, { client });
    expect(row.name).toBe("demo");
    expect(table("projects").rows.size).toBe(1);
  });

  it("getProject returns null when missing", async () => {
    const { client } = makeFakeSupabase();
    const row = await getProject("nope", { client });
    expect(row).toBeNull();
  });

  it("listProjects filters archived by default and orders newest first", async () => {
    const { client, table } = makeFakeSupabase();
    table("projects").seed({
      id: "a",
      name: "A",
      created_at: "2026-04-01T00:00:00Z",
      archived_at: null,
    });
    table("projects").seed({
      id: "b",
      name: "B",
      created_at: "2026-04-20T00:00:00Z",
      archived_at: null,
    });
    table("projects").seed({
      id: "c",
      name: "C (archived)",
      created_at: "2026-04-10T00:00:00Z",
      archived_at: "2026-04-11T00:00:00Z",
    });
    const rows = await listProjects({ client });
    expect(rows.map((r) => r.id)).toEqual(["b", "a"]);
    const all = await listProjects({ client, includeArchived: true });
    expect(all).toHaveLength(3);
  });

  it("archiveProject stamps archived_at", async () => {
    const { client, table } = makeFakeSupabase();
    table("projects").seed({
      id: "p1",
      name: "demo",
      created_at: "2026-04-01T00:00:00Z",
      archived_at: null,
    });
    const archived = await archiveProject("p1", { client });
    expect(archived.archived_at).not.toBeNull();
  });

  it("renameProject updates name", async () => {
    const { client, table } = makeFakeSupabase();
    table("projects").seed({
      id: "p1",
      name: "old",
      created_at: "2026-04-01T00:00:00Z",
      archived_at: null,
    });
    const renamed = await renameProject("p1", "new", { client });
    expect(renamed.name).toBe("new");
  });
});
