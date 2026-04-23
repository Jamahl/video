import "server-only";
import type { Training } from "replicate";
import { replicate } from "@/lib/clients/replicate";
import {
  DEFAULT_LEARNING_RATE,
  DEFAULT_LORA_RANK,
  DEFAULT_TRAINING_STEPS,
  DEFAULT_TRIGGER_WORD,
  LORA_TRAINER_NAME,
  LORA_TRAINER_OWNER,
  LORA_TRAINER_VERSION,
  POLL_INTERVAL_MS,
  POLL_TIMEOUT_MS,
} from "./constants";
import type { LoraTrainingResult } from "./types";

// LORA-1 trainer wrapper.
// Thin adapter over Replicate's trainings API. No Supabase, no Trigger.dev —
// those live in trigger/train-lora.ts so this stays testable with a mock client.
//
// Training flow:
//   1. Ensure the destination "owner/name" model exists (create if not).
//   2. POST /trainings with input_images URL + trigger_word + steps.
//   3. Poll until succeeded/failed/canceled.
//   4. Return `owner/name:versionHash` which Flux Kontext consumes at edit time.
//
// Zip upload is the caller's responsibility — use lib/storage.ts#uploadObject
// + getSignedUrl so the zip is retained for re-training + LORA-2 eval replay.

// Subset of the Replicate client this module actually calls. Using a
// structural type (not Pick<Replicate, ...>) keeps tests cheap: vi.fn mocks
// only need to implement these two methods per surface.
export type TrainerClient = {
  trainings: {
    create: (
      owner: string,
      name: string,
      version: string,
      options: {
        destination: `${string}/${string}`;
        input: Record<string, unknown>;
      },
    ) => Promise<Training>;
    get: (id: string) => Promise<Training>;
  };
  models: {
    get: (owner: string, name: string) => Promise<unknown>;
    create: (
      owner: string,
      name: string,
      options: {
        visibility: "public" | "private";
        hardware: string;
        description?: string;
      },
    ) => Promise<unknown>;
  };
};

export type TrainLoraArgs = {
  /** Signed URL to the training zip (Supabase `videos/lora/{...}.zip` or similar). */
  zipUrl: string;
  /** Replicate destination model `owner/name`. Created on demand. */
  destination: `${string}/${string}`;
  triggerWord?: string;
  steps?: number;
  client?: TrainerClient;
};

export async function trainLora(args: TrainLoraArgs): Promise<LoraTrainingResult> {
  const client: TrainerClient = args.client ?? (replicate() as unknown as TrainerClient);
  const startedAt = Date.now();

  await ensureDestinationModel(client, args.destination);

  const training = await client.trainings.create(
    LORA_TRAINER_OWNER,
    LORA_TRAINER_NAME,
    LORA_TRAINER_VERSION,
    {
      destination: args.destination,
      input: {
        input_images: args.zipUrl,
        trigger_word: args.triggerWord ?? DEFAULT_TRIGGER_WORD,
        steps: args.steps ?? DEFAULT_TRAINING_STEPS,
        learning_rate: DEFAULT_LEARNING_RATE,
        lora_rank: DEFAULT_LORA_RANK,
      },
    },
  );

  const final = await waitForTraining(client, training.id);
  const trainingSeconds = (Date.now() - startedAt) / 1000;

  if (final.status === "succeeded") {
    const version = final.output?.version ?? null;
    return {
      status: "ready",
      replicate_training_id: final.id,
      replicate_model_version: version,
      training_seconds: trainingSeconds,
    };
  }

  return {
    status: "failed",
    replicate_training_id: final.id,
    replicate_model_version: null,
    training_seconds: trainingSeconds,
    error: typeof final.error === "string" ? final.error : `training ${final.status}`,
  };
}

async function ensureDestinationModel(
  client: TrainerClient,
  destination: `${string}/${string}`,
): Promise<void> {
  const [owner, name] = destination.split("/") as [string, string];
  try {
    await client.models.get(owner, name);
    return;
  } catch (err) {
    if (!isNotFound(err)) throw err;
  }
  await client.models.create(owner, name, {
    visibility: "private",
    hardware: "gpu-t4",
    description: "videocursor per-clip subject LoRA (LORA-1)",
  });
}

function isNotFound(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const candidate = err as { status?: number; response?: { status?: number } };
  return candidate.status === 404 || candidate.response?.status === 404;
}

async function waitForTraining(client: TrainerClient, id: string): Promise<Training> {
  const deadline = Date.now() + POLL_TIMEOUT_MS;
  for (;;) {
    const t = await client.trainings.get(id);
    if (t.status === "succeeded" || t.status === "failed" || t.status === "canceled") {
      return t;
    }
    if (Date.now() > deadline) {
      throw new Error(`training ${id} exceeded ${POLL_TIMEOUT_MS}ms`);
    }
    await sleep(POLL_INTERVAL_MS);
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
