import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/db";

import { broadcastJobEvent } from "./realtime";
import { jobChannel } from "./types";

function fakeSupabase(
  sendImpl: (args: unknown, opts?: unknown) => Promise<string> = async () => "ok",
) {
  const sends: Array<{ channel: string; args: unknown; opts?: unknown }> = [];
  const channelFactory = vi.fn((name: string) => ({
    send: vi.fn(async (args: unknown, opts?: unknown) => {
      sends.push({ channel: name, args, opts });
      return sendImpl(args, opts);
    }),
  }));
  const client = { channel: channelFactory } as unknown as SupabaseClient<Database>;
  return { client, sends, channelFactory };
}

describe("broadcastJobEvent", () => {
  it("sends a broadcast on jobChannel(job_id) with the LongJobMessage as payload", async () => {
    const { client, sends, channelFactory } = fakeSupabase();
    const ts = "2026-04-23T00:00:00.000Z";

    const res = await broadcastJobEvent(client, {
      job_id: "j1",
      tool_name: "edit_region",
      event: "stage",
      stage: "masking",
      pct: 20,
      ts,
    });

    expect(res.ok).toBe(true);
    expect(res.status).toBe("ok");
    expect(channelFactory).toHaveBeenCalledWith(jobChannel("j1"));
    expect(sends).toHaveLength(1);
    expect(sends[0].args).toEqual({
      type: "broadcast",
      event: "stage",
      payload: {
        job_id: "j1",
        tool_name: "edit_region",
        event: "stage",
        stage: "masking",
        pct: 20,
        ts,
      },
    });
  });

  it("fills in ts when missing", async () => {
    const { client, sends } = fakeSupabase();
    await broadcastJobEvent(client, {
      job_id: "j2",
      tool_name: "generate_video",
      event: "started",
    });
    const payload = (sends[0].args as { payload: { ts?: string } }).payload;
    expect(payload.ts).toBeTruthy();
  });

  it("refuses to broadcast when job_id is empty", async () => {
    const { client, sends } = fakeSupabase();
    const res = await broadcastJobEvent(client, {
      job_id: "",
      tool_name: "generate_video",
      event: "started",
    });
    expect(res.ok).toBe(false);
    expect(res.status).toBe("missing_job_id");
    expect(sends).toHaveLength(0);
  });

  it("marks the send failed when the underlying channel returns a non-ok status", async () => {
    const { client } = fakeSupabase(async () => "timed out");
    const res = await broadcastJobEvent(client, {
      job_id: "j3",
      tool_name: "generate_video",
      event: "stage",
      stage: "generating",
    });
    expect(res.ok).toBe(false);
    expect(res.status).toBe("timed out");
  });

  it("catches thrown errors from channel.send and reports them on the result", async () => {
    const { client } = fakeSupabase(async () => {
      throw new Error("websocket closed");
    });
    const res = await broadcastJobEvent(client, {
      job_id: "j4",
      tool_name: "generate_video",
      event: "stage",
      stage: "generating",
    });
    expect(res.ok).toBe(false);
    expect(res.status).toBe("websocket closed");
  });

  it("passes timeoutMs through as { timeout } to channel.send()", async () => {
    const { client, sends } = fakeSupabase();
    await broadcastJobEvent(
      client,
      {
        job_id: "j5",
        tool_name: "edit_region",
        event: "completed",
      },
      { timeoutMs: 3_000 },
    );
    expect(sends[0].opts).toEqual({ timeout: 3_000 });
  });
});
