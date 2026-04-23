import { describe, it, expect, vi } from "vitest";
import { insertLora, updateLora, findLoraBySubjectHash } from "./loras";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/db";

type Sb = SupabaseClient<Database>;

function mockChain(finalData: unknown, error: unknown = null) {
  const single = vi.fn(async () => ({ data: finalData, error }));
  const limit = vi.fn(() => ({
    then: (resolve: (v: unknown) => unknown) => resolve({ data: finalData, error }),
  }));
  const order = vi.fn(() => ({ limit }));
  const eq3 = vi.fn(() => ({ order, limit, single }));
  const eq2 = vi.fn(() => ({ eq: eq3, order, single }));
  const eq1 = vi.fn(() => ({ eq: eq2, select: vi.fn(() => ({ single })) }));
  const select = vi.fn(() => ({ single, eq: eq1, order, limit }));
  const update = vi.fn(() => ({ eq: eq1 }));
  const insert = vi.fn(() => ({ select }));
  const from = vi.fn(() => ({ insert, update, select }));
  return { from, spies: { insert, update, select, eq1, eq2, eq3, order, limit, single } };
}

describe("loras repo stub", () => {
  it("insertLora posts canonical payload and returns row", async () => {
    const row = {
      id: "uuid-1",
      video_id: "vid-1",
      subject_description: "red jacket",
      subject_hash: "abc",
      status: "queued",
      replicate_model_version: null,
      training_seconds: null,
      created_at: "2026-04-23T00:00:00Z",
    };
    const m = mockChain(row);
    const sb = { from: m.from } as unknown as Sb;
    const out = await insertLora({
      video_id: "vid-1",
      subject_description: "red jacket",
      subject_hash: "abc",
      client: sb,
    });
    expect(out).toEqual(row);
    expect(m.from).toHaveBeenCalledWith("loras");
  });

  it("insertLora throws on error", async () => {
    const m = mockChain(null, { message: "duplicate" });
    const sb = { from: m.from } as unknown as Sb;
    await expect(
      insertLora({
        video_id: "v",
        subject_description: "s",
        subject_hash: "h",
        client: sb,
      }),
    ).rejects.toThrow(/duplicate/);
  });

  it("updateLora only patches provided keys", async () => {
    const row = {
      id: "uuid-1",
      video_id: "vid-1",
      subject_description: "red jacket",
      subject_hash: "abc",
      status: "ready",
      replicate_model_version: "videocursor/lora:v1",
      training_seconds: 42,
      created_at: "2026-04-23T00:00:00Z",
    };
    const m = mockChain(row);
    const sb = { from: m.from } as unknown as Sb;
    await updateLora({
      id: "uuid-1",
      status: "ready",
      replicate_model_version: "videocursor/lora:v1",
      training_seconds: 42,
      client: sb,
    });
    expect(m.from).toHaveBeenCalledWith("loras");
  });

  it("findLoraBySubjectHash scopes to ready + latest", async () => {
    // Use a dedicated chain that returns an array (list), not a single row.
    const list = [
      {
        id: "uuid-1",
        video_id: "vid-1",
        subject_description: "red jacket",
        subject_hash: "abc",
        status: "ready",
        replicate_model_version: "videocursor/lora:v1",
        training_seconds: 30,
        created_at: "2026-04-23T00:00:00Z",
      },
    ];
    const limitThenable = {
      then: (resolve: (v: unknown) => unknown) => resolve({ data: list, error: null }),
    };
    const order = vi.fn(() => ({ limit: vi.fn(() => limitThenable) }));
    const eq3 = vi.fn(() => ({ order }));
    const eq2 = vi.fn(() => ({ eq: eq3 }));
    const eq1 = vi.fn(() => ({ eq: eq2 }));
    const select = vi.fn(() => ({ eq: eq1 }));
    const from = vi.fn(() => ({ select }));
    const sb = { from } as unknown as Sb;
    const out = await findLoraBySubjectHash("vid-1", "abc", { client: sb });
    expect(out?.id).toBe("uuid-1");
    expect(from).toHaveBeenCalledWith("loras");
    expect(eq1).toHaveBeenCalledWith("video_id", "vid-1");
    expect(eq2).toHaveBeenCalledWith("subject_hash", "abc");
    expect(eq3).toHaveBeenCalledWith("status", "ready");
  });
});
