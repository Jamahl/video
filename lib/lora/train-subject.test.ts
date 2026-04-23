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
  } | null;
  inserted?: { id: string };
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
  const findLimit = {
    then: (resolve: (v: unknown) => unknown) =>
      resolve({
        data: opts.cachedRow
          ? [
              {
                id: opts.cachedRow.id,
                video_id: "vid-1",
                subject_description: "red jacket",
                subject_hash: "abc",
                status: opts.cachedRow.status,
                replicate_model_version: opts.cachedRow.replicate_model_version,
                training_seconds: null,
                created_at: "2026-04-23T00:00:00Z",
              },
            ]
          : [],
        error: null,
      }),
  };
  const findOrder = vi.fn(() => ({ limit: vi.fn(() => findLimit) }));
  // findByHash: .select("*").eq("video_id").eq("subject_hash").order().limit(1) — 2 eq calls
  const findEq2 = vi.fn(() => ({ order: findOrder }));
  const findEq1 = vi.fn(() => ({ eq: findEq2 }));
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
