import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/db";

import { buildEmitter } from "./long-job";
import { InMemoryJobsRepo } from "@/lib/tools/jobs-repo";
import { jobChannel, type LongJobMessage } from "@/lib/tools/types";

function fakeSupabase() {
  const sends: Array<{ channel: string; args: unknown }> = [];
  const channel = vi.fn((name: string) => ({
    send: vi.fn(async (args: unknown) => {
      sends.push({ channel: name, args });
      return "ok" as const;
    }),
  }));
  const client = { channel } as unknown as SupabaseClient<Database>;
  return { client, sends, channel };
}

async function seedRow(repo: InMemoryJobsRepo, tool: string = "generate_video") {
  const { id } = await repo.create({
    project_id: "p1",
    video_id: "v1",
    tool_name: tool,
    params_json: {},
    status: "queued",
  });
  return id;
}

describe("buildEmitter (long-job task)", () => {
  it("appends each LongJobMessage to stage_logs_json and broadcasts over jobChannel(job_id)", async () => {
    const repo = new InMemoryJobsRepo();
    const { client, sends, channel } = fakeSupabase();
    const job_id = await seedRow(repo, "generate_video");

    const emit = buildEmitter({
      job_id,
      tool_name: "generate_video",
      repo,
      supabase: client,
    });

    const msg: LongJobMessage = {
      job_id,
      tool_name: "generate_video",
      event: "stage",
      stage: "generating",
      pct: 40,
    };
    await emit(msg);

    const row = repo.get(job_id)!;
    expect(row.stage_logs_json).toHaveLength(1);
    const stored = row.stage_logs_json[0];
    expect(stored).toMatchObject({
      job_id,
      tool_name: "generate_video",
      event: "stage",
      stage: "generating",
      pct: 40,
    });
    expect(stored.ts).toBeTruthy();

    expect(channel).toHaveBeenCalledWith(jobChannel(job_id));
    expect(sends).toHaveLength(1);
    expect(sends[0].args).toMatchObject({
      type: "broadcast",
      event: "stage",
      payload: {
        job_id,
        tool_name: "generate_video",
        event: "stage",
        stage: "generating",
        pct: 40,
      },
    });
  });

  it("maps stage name → jobs.status when the stage is a JobStatus", async () => {
    const repo = new InMemoryJobsRepo();
    const { client } = fakeSupabase();
    const job_id = await seedRow(repo, "edit_region");
    const emit = buildEmitter({
      job_id,
      tool_name: "edit_region",
      repo,
      supabase: client,
    });

    await emit({ job_id, tool_name: "edit_region", event: "stage", stage: "masking" });
    expect(repo.get(job_id)!.status).toBe("masking");

    await emit({
      job_id,
      tool_name: "edit_region",
      event: "stage",
      stage: "propagating",
    });
    expect(repo.get(job_id)!.status).toBe("propagating");
  });

  it("treats 'failed' and 'retrying' events as status transitions but leaves 'completed' alone", async () => {
    const repo = new InMemoryJobsRepo();
    const { client } = fakeSupabase();
    const job_id = await seedRow(repo, "edit_region");
    await repo.updateStatus(job_id, "propagating"); // in-flight state
    const emit = buildEmitter({
      job_id,
      tool_name: "edit_region",
      repo,
      supabase: client,
    });

    await emit({ job_id, tool_name: "edit_region", event: "retrying" });
    expect(repo.get(job_id)!.status).toBe("retrying");

    // `completed` should NOT overwrite status — dispatcher wrapper owns that.
    await emit({ job_id, tool_name: "edit_region", event: "completed" });
    expect(repo.get(job_id)!.status).toBe("retrying");

    await emit({
      job_id,
      tool_name: "edit_region",
      event: "failed",
      message: "boom",
    });
    expect(repo.get(job_id)!.status).toBe("failed");
  });

  it("still broadcasts even when the repo write throws", async () => {
    const repo = new InMemoryJobsRepo();
    const { client, sends } = fakeSupabase();
    const emit = buildEmitter({
      job_id: "does-not-exist",
      tool_name: "generate_video",
      repo,
      supabase: client,
    });

    await expect(
      emit({
        job_id: "does-not-exist",
        tool_name: "generate_video",
        event: "started",
      }),
    ).resolves.toBeUndefined();
    expect(sends).toHaveLength(1);
  });

  it("broadcast payload preserves the PRD §E.4 LongJobMessage shape exactly", async () => {
    const repo = new InMemoryJobsRepo();
    const { client, sends } = fakeSupabase();
    const job_id = await seedRow(repo, "generate_video");
    const emit = buildEmitter({
      job_id,
      tool_name: "generate_video",
      repo,
      supabase: client,
    });
    await emit({
      job_id,
      tool_name: "generate_video",
      event: "completed",
      payload: { video_id: "out1", video_url: "supabase://videos/out1.mp4" },
    });
    const payload = (sends[0].args as { payload: LongJobMessage }).payload;
    expect(Object.keys(payload).sort()).toEqual(
      ["event", "job_id", "payload", "tool_name", "ts"].sort(),
    );
    expect(payload.event).toBe("completed");
    expect(payload.payload).toEqual({
      video_id: "out1",
      video_url: "supabase://videos/out1.mp4",
    });
  });
});
