import { describe, expect, it } from "vitest";
import { makeFakeSupabase } from "@/test/fake-supabase";
import {
  createLora,
  findByHash,
  getLora,
  listByVideo,
  setStatus,
} from "./loras";

describe("loras repo", () => {
  it("createLora defaults status to queued", async () => {
    const { client } = makeFakeSupabase();
    const row = await createLora(
      { video_id: "v1", subject_description: "person", subject_hash: "h1" },
      { client },
    );
    expect(row.status).toBe("queued");
  });

  it("findByHash returns the latest matching row", async () => {
    const { client, table } = makeFakeSupabase();
    table("loras").seed({
      id: "l-old",
      video_id: "v1",
      subject_description: "p",
      subject_hash: "h1",
      replicate_model_version: "v1",
      status: "ready",
      training_seconds: 30,
      created_at: "2026-04-01T00:00:00Z",
    });
    table("loras").seed({
      id: "l-new",
      video_id: "v1",
      subject_description: "p",
      subject_hash: "h1",
      replicate_model_version: "v2",
      status: "ready",
      training_seconds: 32,
      created_at: "2026-04-10T00:00:00Z",
    });
    const hit = await findByHash("v1", "h1", { client });
    expect(hit?.id).toBe("l-new");
  });

  it("findByHash returns null on miss", async () => {
    const { client } = makeFakeSupabase();
    expect(await findByHash("v1", "miss", { client })).toBeNull();
  });

  it("setStatus moves row to ready and persists training_seconds", async () => {
    const { client, table } = makeFakeSupabase();
    table("loras").seed({
      id: "l1",
      video_id: "v1",
      subject_description: "p",
      subject_hash: "h",
      replicate_model_version: null,
      status: "training",
      training_seconds: null,
      created_at: "2026-04-01T00:00:00Z",
    });
    const updated = await setStatus(
      "l1",
      "ready",
      { replicate_model_version: "ver-x", training_seconds: 42 },
      { client },
    );
    expect(updated.status).toBe("ready");
    expect(updated.training_seconds).toBe(42);
    expect(updated.replicate_model_version).toBe("ver-x");
  });

  it("listByVideo returns newest first", async () => {
    const { client, table } = makeFakeSupabase();
    table("loras").seed({
      id: "a",
      video_id: "v1",
      subject_description: "p",
      subject_hash: "h-a",
      replicate_model_version: null,
      status: "ready",
      training_seconds: null,
      created_at: "2026-04-01T00:00:00Z",
    });
    table("loras").seed({
      id: "b",
      video_id: "v1",
      subject_description: "p",
      subject_hash: "h-b",
      replicate_model_version: null,
      status: "ready",
      training_seconds: null,
      created_at: "2026-04-10T00:00:00Z",
    });
    const rows = await listByVideo("v1", { client });
    expect(rows.map((r) => r.id)).toEqual(["b", "a"]);
  });

  it("getLora returns null when missing", async () => {
    const { client } = makeFakeSupabase();
    expect(await getLora("nope", { client })).toBeNull();
  });
});
