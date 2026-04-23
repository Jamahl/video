import { describe, expect, it } from "vitest";
import { makeFakeSupabase } from "@/test/fake-supabase";
import {
  createEvalRun,
  getEvalRun,
  listByJob,
  listByToolClass,
} from "./eval_runs";

describe("eval_runs repo", () => {
  it("createEvalRun defaults retried to false", async () => {
    const { client } = makeFakeSupabase();
    const row = await createEvalRun(
      { tool_name: "edit_region", clip_ref: "clip-001" },
      { client },
    );
    expect(row.retried).toBe(false);
    expect(row.tool_name).toBe("edit_region");
  });

  it("listByToolClass filters by tool + class and orders newest first", async () => {
    const { client, table } = makeFakeSupabase();
    table("eval_runs").seed({
      id: "r1",
      tool_name: "edit_region",
      edit_class: "recolor",
      clip_ref: "c1",
      manifest_ref: null,
      job_id: null,
      verify_score: 4,
      retried: false,
      latency_ms: 100,
      cogs_usd: null,
      notes: null,
      created_at: "2026-04-01T00:00:00Z",
    });
    table("eval_runs").seed({
      id: "r2",
      tool_name: "edit_region",
      edit_class: "recolor",
      clip_ref: "c2",
      manifest_ref: null,
      job_id: null,
      verify_score: 5,
      retried: false,
      latency_ms: 90,
      cogs_usd: null,
      notes: null,
      created_at: "2026-04-10T00:00:00Z",
    });
    table("eval_runs").seed({
      id: "r3",
      tool_name: "edit_region",
      edit_class: "swap",
      clip_ref: "c3",
      manifest_ref: null,
      job_id: null,
      verify_score: 3,
      retried: true,
      latency_ms: 120,
      cogs_usd: null,
      notes: null,
      created_at: "2026-04-15T00:00:00Z",
    });
    const rows = await listByToolClass("edit_region", "recolor", { client });
    expect(rows.map((r) => r.id)).toEqual(["r2", "r1"]);
    const allTool = await listByToolClass("edit_region", null, { client });
    expect(allTool).toHaveLength(3);
  });

  it("listByJob returns oldest first", async () => {
    const { client, table } = makeFakeSupabase();
    table("eval_runs").seed({
      id: "r1",
      tool_name: "x",
      edit_class: null,
      clip_ref: "c1",
      manifest_ref: null,
      job_id: "job-1",
      verify_score: 4,
      retried: false,
      latency_ms: 100,
      cogs_usd: null,
      notes: null,
      created_at: "2026-04-10T00:00:00Z",
    });
    table("eval_runs").seed({
      id: "r2",
      tool_name: "x",
      edit_class: null,
      clip_ref: "c2",
      manifest_ref: null,
      job_id: "job-1",
      verify_score: 5,
      retried: false,
      latency_ms: 80,
      cogs_usd: null,
      notes: null,
      created_at: "2026-04-01T00:00:00Z",
    });
    const rows = await listByJob("job-1", { client });
    expect(rows.map((r) => r.id)).toEqual(["r2", "r1"]);
  });

  it("getEvalRun returns null when missing", async () => {
    const { client } = makeFakeSupabase();
    expect(await getEvalRun("nope", { client })).toBeNull();
  });
});
