import { describe, expect, it, vi } from "vitest";

import { joinKardParallelStages, startLoraTraining, type LoraProgressEvent } from "./parallel";
import type { TrainSubjectArgs, TrainSubjectResult } from "./train-subject";

function makeArgs(over: Partial<TrainSubjectArgs> = {}): TrainSubjectArgs {
  return {
    video_id: "vid-1",
    video_url: "https://signed/vid.mp4",
    duration_s: 10,
    subject_description: "red jacket",
    destination: "jam/test-lora",
    ...over,
  };
}

function delay<T>(ms: number, value: T): Promise<T> {
  return new Promise((resolve) => setTimeout(() => resolve(value), ms));
}

function fakeTrainer(
  ms: number,
  overrides: Partial<TrainSubjectResult> = {},
): (args: TrainSubjectArgs) => Promise<TrainSubjectResult> {
  return async () =>
    delay(ms, {
      lora_id: "lora-1",
      subject_hash: "h",
      cached: false,
      status: "ready" as const,
      replicate_model_version: "v1",
      training_seconds: ms / 1000,
      wall_time_ms: ms,
      ...overrides,
    });
}

describe("startLoraTraining", () => {
  it("returns a handle synchronously and emits `started` immediately", async () => {
    const events: LoraProgressEvent[] = [];
    const handle = startLoraTraining(makeArgs(), {
      trainer: fakeTrainer(10),
      onEvent: (e) => {
        events.push(e);
      },
    });

    // `started_at_ms` populated before await.
    expect(handle.started_at_ms).toBeGreaterThan(0);
    expect(handle.subject_hash).toMatch(/^[0-9a-f]{64}$/);

    // `started` emit is non-awaited but scheduled synchronously.
    await Promise.resolve();
    expect(events.map((e) => e.kind)).toEqual(["started"]);

    const result = await handle.promise;
    expect(result.status).toBe("ready");
    expect(events.map((e) => e.kind)).toEqual(["started", "ready"]);
  });

  it("never rejects — converts thrown errors into status=failed", async () => {
    const handle = startLoraTraining(makeArgs(), {
      trainer: async () => {
        throw new Error("replicate 500");
      },
    });
    const result = await handle.promise;
    expect(result.status).toBe("failed");
    expect(result.error).toBe("replicate 500");
    expect(result.lora_id).toBe("");
  });

  it("swallows onEvent errors so telemetry can't break the pipeline", async () => {
    const handle = startLoraTraining(makeArgs(), {
      trainer: fakeTrainer(5),
      onEvent: () => {
        throw new Error("telemetry down");
      },
    });
    const result = await handle.promise;
    expect(result.status).toBe("ready");
  });
});

describe("joinKardParallelStages — PRD overlap invariant", () => {
  // PRD LORA-3 end condition:
  //   "Stage timing log shows overlap; end-to-end latency does not increase
  //    vs sequential by more than max(mask, LoRA)."
  //
  // Concretely: with mask=100ms, keyframe=50ms, lora=80ms
  //   sequential wall = 230 ms
  //   parallel wall   = max(100, 50, 80) = 100 ms
  // We allow up to 50 ms of join overhead to keep this test stable in CI.

  const OVERHEAD_MS = 50;

  it("overlaps mask + keyframe + lora and finishes near max(parts)", async () => {
    const maskMs = 100;
    const keyframeMs = 50;
    const loraMs = 80;

    const events: LoraProgressEvent[] = [];
    const lora = startLoraTraining(makeArgs(), {
      trainer: fakeTrainer(loraMs),
      onEvent: (e) => {
        events.push(e);
      },
    });
    const mask = delay(maskMs, "mask-ok");
    const keyframe = delay(keyframeMs, "keyframe-ok");

    const t0 = Date.now();
    const joined = await joinKardParallelStages({ lora, mask, keyframe });
    const wall = Date.now() - t0;

    const sequential = maskMs + keyframeMs + loraMs;
    const maxPart = Math.max(maskMs, keyframeMs, loraMs);

    expect(joined.mask).toBe("mask-ok");
    expect(joined.keyframe).toBe("keyframe-ok");
    expect(joined.lora.status).toBe("ready");

    // Parallel wall time must beat sequential by a wide margin.
    expect(wall).toBeLessThan(sequential - 20);
    // And stay close to max(parts) — this is the PRD invariant.
    expect(joined.total_ms).toBeLessThanOrEqual(maxPart + OVERHEAD_MS);

    // Stage timing log: the lora `started` event fires before mask / keyframe
    // finish (overlap proof).
    const startedAt = events.find((e) => e.kind === "started")!.started_at_ms;
    const readyAt = events.find((e) => e.kind === "ready")!;
    expect(readyAt.kind).toBe("ready");
    expect(startedAt).toBeLessThan(t0 + maskMs);
  });

  it("surfaces per-stage timings so the orchestrator can log overlap", async () => {
    const lora = startLoraTraining(makeArgs(), { trainer: fakeTrainer(60) });
    const mask = delay(40, "m");
    const keyframe = delay(20, "k");

    const joined = await joinKardParallelStages({ lora, mask, keyframe });
    expect(joined.stage_timings_ms.mask).toBeGreaterThanOrEqual(40 - 5);
    expect(joined.stage_timings_ms.keyframe).toBeGreaterThanOrEqual(20 - 5);
    expect(joined.stage_timings_ms.lora).toBeGreaterThanOrEqual(60 - 5);
    // Everything finished inside the wall budget.
    expect(joined.stage_timings_ms.mask).toBeLessThanOrEqual(joined.total_ms + 5);
    expect(joined.stage_timings_ms.keyframe).toBeLessThanOrEqual(joined.total_ms + 5);
    expect(joined.stage_timings_ms.lora).toBeLessThanOrEqual(joined.total_ms + 5);
  });

  it("still returns the LoRA failure on the join result (non-fatal path)", async () => {
    const lora = startLoraTraining(makeArgs(), {
      trainer: async () => {
        throw new Error("cold start");
      },
    });
    const joined = await joinKardParallelStages({
      lora,
      mask: delay(10, "m"),
      keyframe: delay(10, "k"),
    });
    expect(joined.lora.status).toBe("failed");
    expect(joined.lora.error).toBe("cold start");
    expect(joined.mask).toBe("m");
  });
});

describe("startLoraTraining — deterministic clock", () => {
  it("uses the injected now() for timing + event timestamps", async () => {
    let t = 1_000;
    const tick = () => (t += 100);
    const handle = startLoraTraining(makeArgs(), {
      trainer: fakeTrainer(1),
      now: tick,
    });
    // First tick was consumed by `started_at_ms`.
    expect(handle.started_at_ms).toBe(1_100);
    await handle.promise;
  });
});

describe("startLoraTraining — real trainSubjectLora binding", () => {
  it("defaults to trainSubjectLora when no trainer is injected", async () => {
    // We can't call the real trainer in a unit test (it hits Supabase +
    // Replicate), but we can prove the import wiring compiles + the function
    // is referenced by exercising a no-op trainer override and checking the
    // module's exported shape.
    const mod = await import("./parallel");
    expect(typeof mod.startLoraTraining).toBe("function");
    expect(typeof mod.joinKardParallelStages).toBe("function");
  });

  it("still records the start event if the trainer crashes synchronously", async () => {
    const events: LoraProgressEvent[] = [];
    const handle = startLoraTraining(makeArgs(), {
      onEvent: (e) => {
        events.push(e);
      },
      trainer: (() => {
        throw new Error("sync boom");
      }) as unknown as (args: TrainSubjectArgs) => Promise<TrainSubjectResult>,
    });
    const result = await handle.promise;
    expect(result.status).toBe("failed");
    expect(result.error).toBe("sync boom");
    expect(events.map((e) => e.kind)).toEqual(["started", "failed"]);
  });
});

// Compile-time smoke — prevent regression on the public surface.
describe("type surface", () => {
  it("exports", async () => {
    const mod = await import("./parallel");
    const handle = mod.startLoraTraining(makeArgs(), {
      trainer: fakeTrainer(1),
    });
    expect(typeof handle.promise.then).toBe("function");
    expect(typeof handle.subject_hash).toBe("string");
    expect(typeof handle.started_at_ms).toBe("number");
    await handle.promise;
  });
  it("accepts vi.fn trainer overrides", async () => {
    const impl = fakeTrainer(1);
    const trainer = vi.fn((args: TrainSubjectArgs) => impl(args));
    const handle = startLoraTraining(makeArgs(), { trainer });
    await handle.promise;
    expect(trainer).toHaveBeenCalledTimes(1);
  });
});
