import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/db";
import type { LongJobMessage } from "@/lib/tools/types";
import {
  appendReplicateId,
  appendStageLog,
  createJob,
  getJob,
  incrementRetry,
  listByProject,
  setTriggerRunId,
  updateStatus,
  type JobRow,
} from "./jobs";

// In-memory fake for the subset of supabase-js we exercise. Modeled after
// lib/storage.test.ts's fakeClient pattern — we keep a `rows` map and hand
// back a builder that mimics the fluent insert/update/select/eq/single API.

type JobsTable = {
  rows: Map<string, JobRow>;
  /** Seeded at fake-creation time so tests can set up preconditions. */
  seed: (row: JobRow) => void;
};

function makeRow(overrides: Partial<JobRow>): JobRow {
  const base: JobRow = {
    id: overrides.id ?? "job-" + Math.random().toString(36).slice(2, 8),
    project_id: overrides.project_id ?? "proj-1",
    tool_name: overrides.tool_name ?? "hello",
    video_id: null,
    params_json: {},
    stage_logs_json: [],
    replicate_ids_json: [],
    status: "queued",
    trigger_run_id: null,
    output_url: null,
    output_video_id: null,
    error: null,
    verify_score: null,
    retry_count: 0,
    parent_job_id: null,
    cogs_usd: null,
    started_at: null,
    finished_at: null,
    created_at: new Date().toISOString(),
    ...overrides,
  };
  return base;
}

type ExecResult = { data: unknown; error: { message: string } | null };

type BuilderState = {
  op: "select" | "insert" | "update" | null;
  payload: Record<string, unknown> | null;
  filters: Array<{ col: string; val: unknown }>;
  orderBy: string | null;
  orderAsc: boolean;
  limit: number | null;
  single: "one" | "maybe" | null;
};

function fakeClient(initial: JobRow[] = []): {
  client: SupabaseClient<Database>;
  table: JobsTable;
} {
  const rows = new Map<string, JobRow>();
  for (const r of initial) rows.set(r.id, r);

  function makeBuilder() {
    const state: BuilderState = {
      op: null,
      payload: null,
      filters: [],
      orderBy: null,
      orderAsc: false,
      limit: null,
      single: null,
    };

    const exec = async (): Promise<ExecResult> => {
      let result: JobRow[] = [];
      if (state.op === "insert" && state.payload) {
        const overrides = state.payload as Partial<JobRow>;
        const row = makeRow({
          ...overrides,
          id: overrides.id ?? "job-" + (rows.size + 1),
        });
        rows.set(row.id, row);
        result = [row];
      } else if (state.op === "update" && state.payload) {
        const patch = state.payload;
        const matched = [...rows.values()].filter((r) =>
          state.filters.every(
            (f) => (r as unknown as Record<string, unknown>)[f.col] === f.val,
          ),
        );
        for (const r of matched) {
          const next = { ...r, ...(patch as Partial<JobRow>) } as JobRow;
          rows.set(r.id, next);
        }
        result = [...rows.values()].filter((r) =>
          state.filters.every(
            (f) => (r as unknown as Record<string, unknown>)[f.col] === f.val,
          ),
        );
      } else if (state.op === "select") {
        result = [...rows.values()].filter((r) =>
          state.filters.every(
            (f) => (r as unknown as Record<string, unknown>)[f.col] === f.val,
          ),
        );
        if (state.orderBy) {
          const key = state.orderBy;
          result.sort((a, b) => {
            const av = (a as unknown as Record<string, unknown>)[key] as
              | string
              | number
              | null;
            const bv = (b as unknown as Record<string, unknown>)[key] as
              | string
              | number
              | null;
            if (av === bv) return 0;
            const cmp = (av ?? "") < (bv ?? "") ? -1 : 1;
            return state.orderAsc ? cmp : -cmp;
          });
        }
        if (state.limit !== null) result = result.slice(0, state.limit);
      }

      if (state.single === "one") {
        if (result.length !== 1) {
          return { data: null, error: { message: "expected exactly one row" } };
        }
        return { data: result[0], error: null };
      }
      if (state.single === "maybe") {
        if (result.length === 0) return { data: null, error: null };
        if (result.length === 1) return { data: result[0], error: null };
        return { data: null, error: { message: "multiple rows for maybeSingle" } };
      }
      return { data: result, error: null };
    };

    type Builder = {
      select: (cols?: string) => Builder;
      insert: (payload: Record<string, unknown>) => Builder;
      update: (payload: Record<string, unknown>) => Builder;
      eq: (col: string, val: unknown) => Builder;
      order: (col: string, o?: { ascending?: boolean }) => Builder;
      limit: (n: number) => Builder;
      single: () => Promise<ExecResult>;
      maybeSingle: () => Promise<ExecResult>;
      then: <TResult1 = ExecResult, TResult2 = never>(
        resolve: (v: ExecResult) => TResult1 | PromiseLike<TResult1>,
        reject?: (e: unknown) => TResult2 | PromiseLike<TResult2>,
      ) => Promise<TResult1 | TResult2>;
    };

    const builder: Builder = {
      select: () => {
        if (state.op === null) state.op = "select";
        return builder;
      },
      insert: (payload) => {
        state.op = "insert";
        state.payload = payload;
        return builder;
      },
      update: (payload) => {
        state.op = "update";
        state.payload = payload;
        return builder;
      },
      eq: (col, val) => {
        state.filters.push({ col, val });
        return builder;
      },
      order: (col, o) => {
        state.orderBy = col;
        state.orderAsc = !!o?.ascending;
        return builder;
      },
      limit: (n) => {
        state.limit = n;
        return builder;
      },
      single: () => {
        state.single = "one";
        return exec();
      },
      maybeSingle: () => {
        state.single = "maybe";
        return exec();
      },
      then: (resolve, reject) => exec().then(resolve, reject),
    };
    return builder;
  }

  const client = {
    from: () => makeBuilder(),
  } as unknown as SupabaseClient<Database>;

  return {
    client,
    table: {
      rows,
      seed: (row) => rows.set(row.id, row),
    },
  };
}

describe("createJob", () => {
  it("inserts defaults + returns the created row", async () => {
    const { client, table } = fakeClient();
    const row = await createJob(
      { project_id: "p1", tool_name: "hello" },
      { client },
    );
    expect(row.project_id).toBe("p1");
    expect(row.tool_name).toBe("hello");
    expect(row.status).toBe("queued");
    expect(row.stage_logs_json).toEqual([]);
    expect(table.rows.size).toBe(1);
  });

  it("persists params and trigger_run_id when provided", async () => {
    const { client } = fakeClient();
    const row = await createJob(
      {
        project_id: "p1",
        tool_name: "generate_video",
        params_json: { prompt: "hi" },
        trigger_run_id: "tr_abc",
      },
      { client },
    );
    expect(row.params_json).toEqual({ prompt: "hi" });
    expect(row.trigger_run_id).toBe("tr_abc");
  });
});

describe("getJob", () => {
  it("returns the row when present", async () => {
    const seed = makeRow({ id: "j1" });
    const { client } = fakeClient([seed]);
    const row = await getJob("j1", { client });
    expect(row?.id).toBe("j1");
  });

  it("returns null when missing", async () => {
    const { client } = fakeClient();
    const row = await getJob("nope", { client });
    expect(row).toBeNull();
  });
});

describe("listByProject", () => {
  it("orders newest first and respects limit", async () => {
    const older = makeRow({ id: "a", project_id: "p", created_at: "2026-04-01T00:00:00Z" });
    const newer = makeRow({ id: "b", project_id: "p", created_at: "2026-04-10T00:00:00Z" });
    const other = makeRow({ id: "c", project_id: "other", created_at: "2026-04-20T00:00:00Z" });
    const { client } = fakeClient([older, newer, other]);
    const rows = await listByProject("p", { client });
    expect(rows.map((r) => r.id)).toEqual(["b", "a"]);
    const limited = await listByProject("p", { client, limit: 1 });
    expect(limited).toHaveLength(1);
    expect(limited[0].id).toBe("b");
  });
});

describe("updateStatus", () => {
  it("stamps started_at on the first transition out of queued", async () => {
    const row = makeRow({ id: "j1", status: "queued" });
    const { client } = fakeClient([row]);
    const updated = await updateStatus("j1", "running", {}, { client });
    expect(updated.status).toBe("running");
    expect(updated.started_at).not.toBeNull();
    expect(updated.finished_at).toBeNull();
  });

  it("stamps finished_at on terminal status", async () => {
    const row = makeRow({
      id: "j1",
      status: "running",
      started_at: "2026-04-23T10:00:00Z",
    });
    const { client } = fakeClient([row]);
    const updated = await updateStatus("j1", "succeeded", { output_url: "u" }, { client });
    expect(updated.status).toBe("succeeded");
    expect(updated.finished_at).not.toBeNull();
    expect(updated.output_url).toBe("u");
  });

  it("persists error when status is failed", async () => {
    const row = makeRow({ id: "j1", status: "running" });
    const { client } = fakeClient([row]);
    const updated = await updateStatus("j1", "failed", { error: "boom" }, { client });
    expect(updated.status).toBe("failed");
    expect(updated.error).toBe("boom");
  });

  it("throws when job does not exist", async () => {
    const { client } = fakeClient();
    await expect(updateStatus("missing", "running", {}, { client })).rejects.toThrow(
      /job not found/,
    );
  });
});

describe("appendStageLog", () => {
  it("appends to an empty stage_logs_json", async () => {
    const row = makeRow({ id: "j1" });
    const { client } = fakeClient([row]);
    const msg: LongJobMessage = {
      job_id: "j1",
      tool_name: "hello",
      event: "progress",
      pct: 50,
    };
    const updated = await appendStageLog("j1", msg, { client });
    const logs = updated.stage_logs_json as unknown as LongJobMessage[];
    expect(logs).toHaveLength(1);
    expect(logs[0].pct).toBe(50);
    expect(logs[0].ts).toBeTypeOf("string");
  });

  it("appends to an existing list without dropping prior entries", async () => {
    const prior: LongJobMessage = {
      job_id: "j1",
      tool_name: "hello",
      event: "started",
      ts: "2026-04-23T10:00:00Z",
    };
    const row = makeRow({
      id: "j1",
      stage_logs_json: [prior] as unknown as JobRow["stage_logs_json"],
    });
    const { client } = fakeClient([row]);
    const updated = await appendStageLog(
      "j1",
      { job_id: "j1", tool_name: "hello", event: "completed" },
      { client },
    );
    const logs = updated.stage_logs_json as unknown as LongJobMessage[];
    expect(logs).toHaveLength(2);
    expect(logs[0].event).toBe("started");
    expect(logs[1].event).toBe("completed");
  });

  it("fills in job_id when the caller omits it", async () => {
    const row = makeRow({ id: "j1" });
    const { client } = fakeClient([row]);
    const updated = await appendStageLog(
      "j1",
      // Simulate a handler that set tool_name but forgot job_id
      { job_id: "", tool_name: "hello", event: "stage", stage: "masking" },
      { client },
    );
    const logs = updated.stage_logs_json as unknown as LongJobMessage[];
    expect(logs[0].job_id).toBe("j1");
  });
});

describe("appendReplicateId / incrementRetry / setTriggerRunId", () => {
  it("appends replicate ids", async () => {
    const row = makeRow({ id: "j1" });
    const { client } = fakeClient([row]);
    const a = await appendReplicateId("j1", "pred_1", { client });
    expect(a.replicate_ids_json).toEqual(["pred_1"]);
    const b = await appendReplicateId("j1", "pred_2", { client });
    expect(b.replicate_ids_json).toEqual(["pred_1", "pred_2"]);
  });

  it("increments retry_count and sets status to retrying", async () => {
    const row = makeRow({ id: "j1", retry_count: 2, status: "running" });
    const { client } = fakeClient([row]);
    const updated = await incrementRetry("j1", { client });
    expect(updated.retry_count).toBe(3);
    expect(updated.status).toBe("retrying");
  });

  it("persists the trigger run id", async () => {
    const row = makeRow({ id: "j1" });
    const { client } = fakeClient([row]);
    const updated = await setTriggerRunId("j1", "run_xyz", { client });
    expect(updated.trigger_run_id).toBe("run_xyz");
  });
});
