import { describe, expect, it } from "vitest";
import { InMemoryJobsRepo } from "./jobs-repo";
import type { LongJobMessage } from "./types";

// lib/repo/jobs.ts (DB-4) has its own exhaustive Supabase-backed tests in
// lib/repo/jobs.test.ts. Here we only cover the dispatcher-facing in-memory
// implementation used by ORC tests.

describe("InMemoryJobsRepo", () => {
  it("creates a row with defaults and records status transitions", async () => {
    const repo = new InMemoryJobsRepo();
    const { id } = await repo.create({
      project_id: "p1",
      tool_name: "hello",
      params_json: { a: 1 },
    });
    expect(repo.get(id)).toMatchObject({
      project_id: "p1",
      tool_name: "hello",
      status: "queued",
      params_json: { a: 1 },
    });

    await repo.updateStatus(id, "running");
    await repo.updateStatus(id, "succeeded", { output_url: "u" });
    expect(repo.get(id)!.status).toBe("succeeded");
    // Auto-stamp matches DB-4's behavior.
    expect(repo.get(id)!.started_at).toBeTruthy();
    expect(repo.get(id)!.finished_at).toBeTruthy();
    expect(repo.get(id)!.patch.output_url).toBe("u");
  });

  it("appends stage logs in order and returns a copy from getStageLogs", async () => {
    const repo = new InMemoryJobsRepo();
    const { id } = await repo.create({
      project_id: "p1",
      tool_name: "hello",
      params_json: {},
    });
    const m: LongJobMessage = {
      job_id: id,
      tool_name: "hello",
      event: "started",
      ts: "t",
    };
    await repo.appendStageLog(id, m);
    await repo.appendStageLog(id, { ...m, event: "stage", stage: "running" });
    const logs = await repo.getStageLogs(id);
    expect(logs.map((l) => l.event)).toEqual(["started", "stage"]);
    logs.push({ ...m, event: "failed" });
    // Returned array must be a copy — mutation shouldn't change stored state.
    expect((await repo.getStageLogs(id)).length).toBe(2);
  });

  it("stamps started_at only on first transition out of queued", async () => {
    const repo = new InMemoryJobsRepo();
    const { id } = await repo.create({
      project_id: "p1",
      tool_name: "hello",
      params_json: {},
    });
    await repo.updateStatus(id, "running");
    const t1 = repo.get(id)!.started_at!;
    await repo.updateStatus(id, "masking");
    const t2 = repo.get(id)!.started_at!;
    expect(t1).toBe(t2);
  });

  it("throws on unknown job ids", async () => {
    const repo = new InMemoryJobsRepo();
    await expect(
      repo.appendStageLog("nope", {
        job_id: "nope",
        tool_name: "hello",
        event: "started",
      }),
    ).rejects.toThrow(/no such job/);
    await expect(repo.getStageLogs("nope")).rejects.toThrow(/no such job/);
  });
});
