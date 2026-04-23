import { describe, expect, it } from "vitest";
import { makeFakeSupabase } from "@/test/fake-supabase";
import { createMessage, getMessage, listByProject } from "./messages";

describe("messages repo", () => {
  it("createMessage inserts with role + content", async () => {
    const { client } = makeFakeSupabase();
    const row = await createMessage(
      { project_id: "p1", role: "user", content: "hi" },
      { client },
    );
    expect(row.role).toBe("user");
    expect(row.content).toBe("hi");
    expect(row.tool_calls_json).toBeNull();
  });

  it("stores tool_calls_json for assistant messages", async () => {
    const { client } = makeFakeSupabase();
    const tools = [{ id: "c1", name: "describe_video", args: { video_id: "v" } }];
    const row = await createMessage(
      { project_id: "p1", role: "assistant", tool_calls_json: tools },
      { client },
    );
    expect(row.tool_calls_json).toEqual(tools);
  });

  it("listByProject returns oldest first", async () => {
    const { client, table } = makeFakeSupabase();
    table("messages").seed({
      id: "m2",
      project_id: "p1",
      role: "assistant",
      content: "b",
      created_at: "2026-04-10T00:00:00Z",
      tool_calls_json: null,
      created_video_id: null,
    });
    table("messages").seed({
      id: "m1",
      project_id: "p1",
      role: "user",
      content: "a",
      created_at: "2026-04-01T00:00:00Z",
      tool_calls_json: null,
      created_video_id: null,
    });
    const rows = await listByProject("p1", { client });
    expect(rows.map((r) => r.id)).toEqual(["m1", "m2"]);
  });

  it("getMessage returns null when missing", async () => {
    const { client } = makeFakeSupabase();
    expect(await getMessage("nope", { client })).toBeNull();
  });
});
