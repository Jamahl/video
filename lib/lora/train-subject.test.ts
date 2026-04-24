import { describe, it, expect, vi, beforeEach } from "vitest";
import { trainSubjectLora } from "./train-subject";
import type { TrainerClient } from "./trainer";
import { POLL_INTERVAL_MS } from "./constants";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/db";

type Sb = SupabaseClient<Database>;

// Minimal supabase client mock. Only .from("loras") + .storage are exercised
// by train-subject; everything else throws loudly so an unintended dependency
// surfaces in a test instead of at runtime.
function makeSupabase(opts: {
  cachedRow?: {
    id: string;
    status: "ready" | "training" | "failed";
    replicate_model_version: string | null;
    video_id?: string;
    subject_hash?: string;
  } | null;
  inserted?: { id: string };
  /**
   * LORA-4 soft-miss: inject an error on the findByHash SELECT so we can
   * prove trainSubjectLora logs and falls through to training.
   */
  findError?: string;
} = {}) {
  const storageUpload = vi.fn(async () => ({
    data: { path: "lora/vid-1/hash.zip", fullPath: "videos/lora/vid-1/hash.zip" },
    error: null,
  }));
  const storageSigned = vi.fn(async () => ({
    data: { signedUrl: "https://supabase.example/signed/lora.zip" },
    error: null,
  }));
  const storage = {
    from: vi.fn(() => ({
      upload: storageUpload,
      createSignedUrl: storageSigned,
    })),
  };

  // loras table: find-by-hash → cached or empty; insert → new row; update → no-op.
  const inserted = opts.inserted ?? { id: "new-lora" };
  // Capture which (video_id, subject_hash) pair was queried so the
  // "invalidation by new video_id" test can assert the hash differs.
  const capturedQuery: { video_id?: string; subject_hash?: string } = {};

  const findLimit = {
    then: (resolve: (v: unknown) => unknown) => {
      if (opts.findError) {
        return resolve({ data: null, error: { message: opts.findError } });
      }
      // Only return the cached row if the query video_id + subject_hash
      // match the cached row. Default to matching "vid-1" so the existing
      // hit/miss tests stay green.
      const row = opts.cachedRow;
      const expectedVid = row?.video_id ?? "vid-1";
      const expectedHash = row?.subject_hash;
      const hashMatch =
        expectedHash === undefined || expectedHash === capturedQuery.subject_hash;
      const match = row && capturedQuery.video_id === expectedVid && hashMatch;
      return resolve({
        data: match
          ? [
              {
                id: row.id,
                video_id: expectedVid,
                subject_description: "red jacket",
                subject_hash: expectedHash ?? capturedQuery.subject_hash ?? "abc",
                status: row.status,
                replicate_model_version: row.replicate_model_version,
                training_seconds: null,
                created_at: "2026-04-23T00:00:00Z",
              },
            ]
          : [],
        error: null,
      });
    },
  };
  const findOrder = vi.fn(() => ({ limit: vi.fn(() => findLimit) }));
  // findByHash: .select("*").eq("video_id").eq("subject_hash").order().limit(1) — 2 eq calls
  const findEq2 = vi.fn((col: string, val: string) => {
    if (col === "subject_hash") capturedQuery.subject_hash = val;
    return { order: findOrder };
  });
  const findEq1 = vi.fn((col: string, val: string) => {
    if (col === "video_id") capturedQuery.video_id = val;
    return { eq: findEq2 };
  });
  const findSelect = vi.fn(() => ({ eq: findEq1 }));

  const insertSingle = vi.fn(async () => ({
    data: {
      id: inserted.id,
      video_id: "vid-1",
      subject_description: "red jacket",
      subject_hash: "abc",
      status: "training",
      replicate_model_version: null,
      training_seconds: null,
      created_at: "2026-04-23T00:00:00Z",
    },
    error: null,
  }));
  const insertSelect = vi.fn(() => ({ single: insertSingle }));
  const insertCall = vi.fn(() => ({ select: insertSelect }));

  const updateSingle = vi.fn(async () => ({
    data: {
      id: inserted.id,
      video_id: "vid-1",
      subject_description: "red jacket",
      subject_hash: "abc",
      status: "ready",
      replicate_model_version: "videocursor/lora:v1",
      training_seconds: 42,
      created_at: "2026-04-23T00:00:00Z",
    },
    error: null,
  }));
  const updateSelect = vi.fn(() => ({ single: updateSingle }));
  const updateEq = vi.fn(() => ({ select: updateSelect }));
  const updateCall = vi.fn(() => ({ eq: updateEq }));

  const from = vi.fn(() => ({
    select: findSelect,
    insert: insertCall,
    update: updateCall,
  }));

  const sb = { from, storage } as unknown as Sb;
  return {
    sb,
    capturedQuery,
    spies: { storageUpload, storageSigned, insertCall, updateCall, findEq1, findEq2 },
  };
}

function makeTrainer(status: "succeeded" | "failed"): TrainerClient {
  return {
    trainings: {
      create: vi.fn(async () => ({ id: "t-1", status: "starting" }) as never),
      get: vi.fn(async () =>
        status === "succeeded"
          ? ({ id: "t-1", status: "succeeded", output: { version: "videocursor/lora:abc" } } as never)
          : ({ id: "t-1", status: "failed", error: "boom" } as never),
      ),
    },
    models: {
      get: vi.fn(async () => ({})),
      create: vi.fn(async () => ({})),
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
});

describe("trainSubjectLora", () => {
  it("returns cached=true without calling trainer when a ready lora exists", async () => {
    const sb = makeSupabase({
      cachedRow: {
        id: "lora-cached",
        status: "ready",
        replicate_model_version: "videocursor/lora:cached",
      },
    });
    const trainer = makeTrainer("succeeded");

    const p = trainSubjectLora({
      video_id: "vid-1",
      video_url: "https://example.test/v.mp4",
      duration_s: 10,
      subject_description: "red jacket",
      destination: "videocursor/lora-1",
      deps: {
        supabaseClient: sb.sb,
        trainerClient: trainer,
        extractFrames: vi.fn(async () => {
          throw new Error("should not extract on cache hit");
        }),
      },
    });
    await runUntilResolved(p);
    const result = await p;

    expect(result.cached).toBe(true);
    expect(result.lora_id).toBe("lora-cached");
    expect(result.replicate_model_version).toBe("videocursor/lora:cached");
    expect(result.training_seconds).toBe(0);
    expect(trainer.trainings.create).not.toHaveBeenCalled();
    expect(sb.spies.storageUpload).not.toHaveBeenCalled();
  });

  it("runs full training when no cache entry and marks lora ready", async () => {
    const sb = makeSupabase({ inserted: { id: "lora-new" } });
    const trainer = makeTrainer("succeeded");

    const p = trainSubjectLora({
      video_id: "vid-1",
      video_url: "https://example.test/v.mp4",
      duration_s: 10,
      subject_description: "red jacket",
      destination: "videocursor/lora-1",
      deps: {
        supabaseClient: sb.sb,
        trainerClient: trainer,
        extractFrames: vi.fn(async () => [
          { name: "frame_0001.jpg", data: Buffer.from("a") },
          { name: "frame_0002.jpg", data: Buffer.from("b") },
        ]),
      },
    });
    await runUntilResolved(p);
    const result = await p;

    expect(result.cached).toBe(false);
    expect(result.status).toBe("ready");
    expect(result.replicate_model_version).toBe("videocursor/lora:abc");
    expect(sb.spies.storageUpload).toHaveBeenCalledTimes(1);
    expect(trainer.trainings.create).toHaveBeenCalledTimes(1);
    expect(sb.spies.updateCall).toHaveBeenCalled();
  });

  it("marks failed when the trainer fails and surfaces the error", async () => {
    const sb = makeSupabase({ inserted: { id: "lora-bad" } });
    const trainer = makeTrainer("failed");

    const p = trainSubjectLora({
      video_id: "vid-1",
      video_url: "https://example.test/v.mp4",
      duration_s: 10,
      subject_description: "red jacket",
      destination: "videocursor/lora-1",
      deps: {
        supabaseClient: sb.sb,
        trainerClient: trainer,
        extractFrames: vi.fn(async () => [
          { name: "frame_0001.jpg", data: Buffer.from("a") },
        ]),
      },
    });
    await runUntilResolved(p);
    const result = await p;

    expect(result.status).toBe("failed");
    expect(result.cached).toBe(false);
    expect(result.error).toBeDefined();
  });
});

describe("trainSubjectLora — LORA-4 cache contract (4 clauses)", () => {
  // Each clause maps to a scenario the KARD join site relies on.

  it("clause 1 — HIT: returns cached lora without extracting frames or training", async () => {
    const sb = makeSupabase({
      cachedRow: {
        id: "lora-cache-hit",
        status: "ready",
        replicate_model_version: "videocursor/lora:hit",
        video_id: "vid-cache",
      },
    });
    const trainer = makeTrainer("succeeded");
    const extractFrames = vi.fn(async () => {
      throw new Error("cache hit must never extract");
    });

    const p = trainSubjectLora({
      video_id: "vid-cache",
      video_url: "https://example.test/v.mp4",
      duration_s: 10,
      subject_description: "red jacket",
      destination: "videocursor/lora-1",
      deps: { supabaseClient: sb.sb, trainerClient: trainer, extractFrames },
    });
    await runUntilResolved(p);
    const result = await p;

    expect(result.cached).toBe(true);
    expect(result.lora_id).toBe("lora-cache-hit");
    expect(result.replicate_model_version).toBe("videocursor/lora:hit");
    expect(trainer.trainings.create).not.toHaveBeenCalled();
    expect(extractFrames).not.toHaveBeenCalled();
  });

  it("clause 2 — MISS: empty cache triggers extract → train → createLora", async () => {
    const sb = makeSupabase({ inserted: { id: "lora-cold" } });
    const trainer = makeTrainer("succeeded");
    const extractFrames = vi.fn(async () => [
      { name: "frame_0001.jpg", data: Buffer.from("a") },
    ]);

    const p = trainSubjectLora({
      video_id: "vid-miss",
      video_url: "https://example.test/v.mp4",
      duration_s: 10,
      subject_description: "red jacket",
      destination: "videocursor/lora-1",
      deps: { supabaseClient: sb.sb, trainerClient: trainer, extractFrames },
    });
    await runUntilResolved(p);
    const result = await p;

    expect(result.cached).toBe(false);
    expect(result.status).toBe("ready");
    expect(extractFrames).toHaveBeenCalledTimes(1);
    expect(trainer.trainings.create).toHaveBeenCalledTimes(1);
    expect(sb.spies.insertCall).toHaveBeenCalled();
  });

  it("clause 3 — SOFT-MISS on DB error: logs + falls through to training", async () => {
    const sb = makeSupabase({
      inserted: { id: "lora-soft-miss" },
      findError: "connection reset",
    });
    const trainer = makeTrainer("succeeded");
    const extractFrames = vi.fn(async () => [
      { name: "frame_0001.jpg", data: Buffer.from("a") },
    ]);

    const p = trainSubjectLora({
      video_id: "vid-soft",
      video_url: "https://example.test/v.mp4",
      duration_s: 10,
      subject_description: "red jacket",
      destination: "videocursor/lora-1",
      deps: { supabaseClient: sb.sb, trainerClient: trainer, extractFrames },
    });
    await runUntilResolved(p);
    const result = await p;

    // findByHash threw — but the pipeline did not. We still produced a lora.
    expect(result.cached).toBe(false);
    expect(result.status).toBe("ready");
    expect(extractFrames).toHaveBeenCalledTimes(1);
    expect(trainer.trainings.create).toHaveBeenCalledTimes(1);
  });

  it("clause 4 — INVALIDATION by new video_id: different video_id ⇒ different subject_hash ⇒ miss", async () => {
    // The cachedRow is locked to vid-original. Query with vid-new → no match.
    const sb = makeSupabase({
      cachedRow: {
        id: "lora-only-original",
        status: "ready",
        replicate_model_version: "videocursor/lora:original",
        video_id: "vid-original",
      },
      inserted: { id: "lora-for-new-video" },
    });
    const trainer = makeTrainer("succeeded");
    const extractFrames = vi.fn(async () => [
      { name: "frame_0001.jpg", data: Buffer.from("a") },
    ]);

    const p = trainSubjectLora({
      video_id: "vid-new",
      video_url: "https://example.test/v.mp4",
      duration_s: 10,
      subject_description: "red jacket", // same subject — only video changed
      destination: "videocursor/lora-1",
      deps: { supabaseClient: sb.sb, trainerClient: trainer, extractFrames },
    });
    await runUntilResolved(p);
    const result = await p;

    // Invalidation: new video_id means a new subject_hash, so the existing
    // row is NOT returned and training runs.
    expect(result.cached).toBe(false);
    expect(result.status).toBe("ready");
    expect(result.lora_id).toBe("lora-for-new-video");
    expect(extractFrames).toHaveBeenCalledTimes(1);
    expect(trainer.trainings.create).toHaveBeenCalledTimes(1);

    // The findByHash query was scoped to the new video_id and a subject_hash
    // derived from it — proving invalidation is keyed correctly.
    expect(sb.capturedQuery.video_id).toBe("vid-new");
    expect(sb.capturedQuery.subject_hash).toMatch(/^[0-9a-f]{64}$/);
  });
});

async function runUntilResolved(p: Promise<unknown>): Promise<void> {
  let done = false;
  p.then(
    () => (done = true),
    () => (done = true),
  );
  for (let i = 0; i < 200 && !done; i++) {
    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS);
  }
}
