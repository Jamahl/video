import { describe, it, expect, vi, beforeEach } from "vitest";
import { trainLora, type TrainerClient } from "./trainer";
import {
  LORA_TRAINER_NAME,
  LORA_TRAINER_OWNER,
  LORA_TRAINER_VERSION,
  POLL_INTERVAL_MS,
} from "./constants";

type TrainingStatus = "starting" | "processing" | "succeeded" | "failed" | "canceled";

type Harness = {
  client: TrainerClient;
  spies: {
    trainingsCreate: ReturnType<typeof vi.fn>;
    trainingsGet: ReturnType<typeof vi.fn>;
    modelsGet: ReturnType<typeof vi.fn>;
    modelsCreate: ReturnType<typeof vi.fn>;
  };
};

function makeHarness(
  trainingStatuses: TrainingStatus[],
  opts: { finalVersion?: string; modelExists?: boolean } = {},
): Harness {
  let idx = 0;
  const lastId = "training-1";

  const trainingsCreate = vi.fn(async () => ({ id: lastId, status: "starting" as TrainingStatus }));
  const trainingsGet = vi.fn(async () => {
    const status = trainingStatuses[Math.min(idx, trainingStatuses.length - 1)];
    idx++;
    const base = { id: lastId, status };
    if (status === "succeeded") {
      return { ...base, output: { version: opts.finalVersion ?? "videocursor/lora-1:v1" } };
    }
    if (status === "failed") return { ...base, error: "oops" };
    return base;
  });
  const modelsGet = opts.modelExists
    ? vi.fn(async () => ({ owner: "videocursor", name: "lora-1" }))
    : vi.fn(async () => {
        const err: { status?: number } & Error = Object.assign(new Error("not found"), {
          status: 404,
        });
        throw err;
      });
  const modelsCreate = vi.fn(async () => ({}));

  const client = {
    trainings: { create: trainingsCreate, get: trainingsGet },
    models: { get: modelsGet, create: modelsCreate },
  } as unknown as TrainerClient;

  return { client, spies: { trainingsCreate, trainingsGet, modelsGet, modelsCreate } };
}

beforeEach(() => {
  vi.useFakeTimers();
});

describe("trainLora", () => {
  it("ensures destination, submits training, returns model version on success", async () => {
    const h = makeHarness(["processing", "succeeded"], {
      finalVersion: "videocursor/lora-1:abc123",
    });

    const p = trainLora({
      zipUrl: "https://supabase.example/signed/lora.zip",
      destination: "videocursor/lora-1",
      client: h.client,
    });

    await runUntilResolved(p);
    const result = await p;

    expect(h.spies.modelsGet).toHaveBeenCalledWith("videocursor", "lora-1");
    expect(h.spies.modelsCreate).toHaveBeenCalledWith(
      "videocursor",
      "lora-1",
      expect.objectContaining({ visibility: "private", hardware: "gpu-t4" }),
    );
    expect(h.spies.trainingsCreate).toHaveBeenCalledWith(
      LORA_TRAINER_OWNER,
      LORA_TRAINER_NAME,
      LORA_TRAINER_VERSION,
      expect.objectContaining({
        destination: "videocursor/lora-1",
        input: expect.objectContaining({
          input_images: "https://supabase.example/signed/lora.zip",
          trigger_word: expect.any(String),
          steps: expect.any(Number),
        }),
      }),
    );
    expect(result.status).toBe("ready");
    expect(result.replicate_model_version).toBe("videocursor/lora-1:abc123");
    expect(result.training_seconds).toBeGreaterThanOrEqual(0);
  });

  it("skips model creation when destination already exists", async () => {
    const h = makeHarness(["succeeded"], { modelExists: true });
    const p = trainLora({
      zipUrl: "https://x/z.zip",
      destination: "videocursor/lora-cached",
      client: h.client,
    });
    await runUntilResolved(p);
    await p;
    expect(h.spies.modelsCreate).not.toHaveBeenCalled();
  });

  it("returns failed status when training ends in failed", async () => {
    const h = makeHarness(["processing", "failed"]);
    const p = trainLora({
      zipUrl: "https://x/z.zip",
      destination: "videocursor/lora-fail",
      client: h.client,
    });
    await runUntilResolved(p);
    const result = await p;
    expect(result.status).toBe("failed");
    expect(result.replicate_model_version).toBeNull();
    expect(result.error).toBeDefined();
  });

  it("passes custom trigger_word and steps through", async () => {
    const h = makeHarness(["succeeded"]);
    const p = trainLora({
      zipUrl: "https://x/z.zip",
      destination: "videocursor/lora-1",
      triggerWord: "REDJKT",
      steps: 1500,
      client: h.client,
    });
    await runUntilResolved(p);
    await p;
    expect(h.spies.trainingsCreate).toHaveBeenCalledWith(
      expect.any(String),
      expect.any(String),
      expect.any(String),
      expect.objectContaining({
        input: expect.objectContaining({ trigger_word: "REDJKT", steps: 1500 }),
      }),
    );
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
