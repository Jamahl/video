// generate_video handler (GEN-1..4).
//
// PRD §E.2 generation tool + §16 COGS tracking.
//
// This is the *long-handler* run inside the ORC-4 long-job Trigger.dev task.
// It receives a HandlerContext whose `emitStage` appends a LongJobMessage to
// jobs.stage_logs_json and broadcasts over Supabase Realtime. The long-job
// wrapper already emitted `started` before this fires, and handles the
// terminal completed/failed transition from the return value / thrown
// error — so this handler only emits in-flight stages.
//
// Stages (PRD §E.4): queued → generating(pct) → downloading.

import "server-only";
import type { z } from "zod";
import { BUCKETS } from "@/lib/clients/supabase";
import { getSignedUrl, uploadObject } from "@/lib/storage";
import { generateVideoInput } from "@/lib/tools/schemas";
import type { HandlerContext, LongToolHandler } from "@/lib/tools/dispatch";
import {
  runPrediction,
  type RunPredictionFn,
  ReplicateRunError,
} from "@/lib/tools/providers/replicate-run";
import {
  MODEL_PINS,
  actualCostUsd,
  projectedCostUsd,
  type ReplicateModelPin,
} from "@/lib/tools/providers/replicate-models";
import { insertVideo } from "@/lib/repo/videos";

export type GenerateVideoInput = z.infer<typeof generateVideoInput>;

export type GenerateVideoOutput = {
  video_id: string;
  video_url: string;
  thumb_url: string | null;
  duration_s: number;
  cogs_usd: number;
  model: string;
  replicate_prediction_id: string;
  storage_key: string;
  supabase_uri: string;
  elapsed_ms: number;
};

export type GenerateVideoDeps = {
  runPrediction?: RunPredictionFn;
  fetch?: typeof fetch;
  maxCostUsdPerVideo?: number; // GEN-3 cost guard
  // Lets tests assert Veo behavior without setting real env vars.
  vertexCredsPresent?: () => boolean;
};

// Per-prediction wall-clock budget. Used for pct estimation only — not a kill timer.
const BUDGET_MS_BY_MODEL: Record<string, number> = {
  "wan-2.2": 180_000,
  "kling-2.1": 240_000,
  "veo-3": 240_000,
};

// Default per-video cost ceiling. Applies to every tier; premium calls must
// fit under this before we spend a cent.
const DEFAULT_MAX_COST_USD = 5;

export function makeGenerateVideoHandler(
  deps: GenerateVideoDeps = {},
): (
  input: GenerateVideoInput,
  ctx: HandlerContext,
) => Promise<GenerateVideoOutput> {
  const run = deps.runPrediction ?? runPrediction;
  const fetchFn = deps.fetch ?? fetch;
  const maxCostUsd = deps.maxCostUsdPerVideo ?? DEFAULT_MAX_COST_USD;
  const hasVertexCreds = deps.vertexCredsPresent ?? defaultVertexCredsPresent;

  return async (input, ctx) => {
    const started = Date.now();
    const parsed = generateVideoInput.parse(input);

    const pin = pickModel(parsed);

    // GEN-3: Veo 3 is Vertex-only per boss direction. The Replicate
    // google/veo-3-fast slug is a known fallback (pinned in
    // replicate-models.ts) but not wired until Vertex creds exist.
    if (parsed.model === "veo-3" && !hasVertexCreds()) {
      const projectedCost = projectedCostUsd(pin, parsed.duration_s);
      throw new Error(
        `model_unavailable: veo-3 requires Google Vertex AI credentials ` +
          `(GOOGLE_VERTEX_PROJECT_ID + GOOGLE_APPLICATION_CREDENTIALS). ` +
          `Projected cost would have been ~$${projectedCost.toFixed(2)}. ` +
          `See docs/agents/gen-models.md.`,
      );
    }

    // Cost guard: upper-bound projected cost before we spend a cent.
    const projectedCost = projectedCostUsd(pin, parsed.duration_s);
    if (projectedCost > maxCostUsd) {
      throw new Error(
        `cost_guard_exceeded: ${parsed.model} @ ${parsed.duration_s}s ≈ $${projectedCost.toFixed(2)} > cap $${maxCostUsd.toFixed(2)}`,
      );
    }

    const budgetMs = BUDGET_MS_BY_MODEL[parsed.model] ?? 180_000;

    await ctx.emitStage("queued", {
      message: `Queued on Replicate (${pin.name}).`,
      payload: {
        model: parsed.model,
        replicate_slug: pin.slug,
        replicate_version: pin.version,
        projected_cost_usd: projectedCost,
      },
    });

    const { input: replicateInput, deliveredDurationS } = buildReplicateInput(
      parsed,
      pin,
    );

    const prediction = await run({
      version: pin.version,
      input: replicateInput,
      budgetMs,
      signal: ctx.signal,
      onProgress: async ({ id, pct, status }) => {
        if (status === "starting") return; // still queued — skip the "generating" emit
        await ctx.emitStage("generating", {
          pct,
          payload: { replicate_prediction_id: id },
        });
      },
    }).catch((err) => {
      throw mapReplicateError(err);
    });

    await ctx.emitStage("downloading", { message: "Downloading output." });

    const sourceUrl = extractOutputUrl(prediction.output);
    const bytes = await downloadBytes(sourceUrl, fetchFn);

    const objectPath = `generated/${ctx.job_id}/${cryptoSlug()}.mp4`;
    const upload = await uploadObject(BUCKETS.videos, objectPath, bytes, {
      contentType: "video/mp4",
    });
    const signedUrl = await getSignedUrl(BUCKETS.videos, upload.path);

    const videoRow = await insertVideo({
      project_id: ctx.project_id,
      source_type: "generated",
      storage_key: upload.storageKey,
      video_url: signedUrl,
      prompt: parsed.prompt,
      aspect_ratio: parsed.aspect_ratio,
      duration_s: deliveredDurationS,
    });

    const predictSeconds =
      typeof prediction.metrics?.predict_time === "number"
        ? (prediction.metrics.predict_time as number)
        : deliveredDurationS;
    const cogsUsd = round2(
      actualCostUsd(pin, {
        duration_s: deliveredDurationS,
        predict_time_s: predictSeconds,
      }),
    );
    const elapsedMs = Date.now() - started;

    return {
      video_id: videoRow.id,
      video_url: signedUrl,
      thumb_url: null,
      duration_s: deliveredDurationS,
      cogs_usd: cogsUsd,
      model: parsed.model,
      replicate_prediction_id: prediction.id,
      storage_key: upload.storageKey,
      supabase_uri: upload.supabaseUri,
      elapsed_ms: elapsedMs,
    };
  };
}

export const generateVideoHandler = makeGenerateVideoHandler();

// Dispatch-shaped LongToolHandler, ready to register via
// registerLongHandler(). Types narrow `args` to the zod-validated input.
export const generateVideoLongHandler: LongToolHandler = {
  name: "generate_video",
  run: async (args, ctx) => {
    const parsed = generateVideoInput.parse(args);
    return generateVideoHandler(parsed, ctx);
  },
};

function pickModel(p: GenerateVideoInput): ReplicateModelPin {
  // i2v when a reference image is provided on Wan (GEN-4).
  if (p.model === "wan-2.2" && p.reference_image_url) {
    return MODEL_PINS["wan-2.2-i2v"];
  }
  return MODEL_PINS[p.model];
}

function defaultVertexCredsPresent(): boolean {
  return Boolean(
    process.env.GOOGLE_VERTEX_PROJECT_ID &&
      (process.env.GOOGLE_APPLICATION_CREDENTIALS ||
        process.env.GOOGLE_VERTEX_CREDENTIALS_JSON),
  );
}

type BuiltInput = {
  input: Record<string, unknown>;
  // Delivered length of the generated clip. May differ from the requested
  // `duration_s` when the provider only supports a coarse enum (Kling: 5|10).
  deliveredDurationS: number;
};

function buildReplicateInput(
  p: GenerateVideoInput,
  pin: ReplicateModelPin,
): BuiltInput {
  switch (pin.slug) {
    case "wan-video/wan-2.2-t2v-fast": {
      const { fps, num_frames } = wanFrameBudget(p.duration_s);
      return {
        input: {
          prompt: p.prompt,
          aspect_ratio: p.aspect_ratio,
          num_frames,
          frames_per_second: fps,
          go_fast: true,
          interpolate_output: true,
          resolution: "480p",
        },
        deliveredDurationS: num_frames / fps,
      };
    }
    case "wan-video/wan-2.2-i2v-fast": {
      if (!p.reference_image_url) {
        throw new Error("wan-2.2-i2v requires reference_image_url");
      }
      const { fps, num_frames } = wanFrameBudget(p.duration_s);
      return {
        input: {
          prompt: p.prompt,
          image: p.reference_image_url,
          num_frames,
          frames_per_second: fps,
          go_fast: true,
          interpolate_output: true,
          resolution: "480p",
        },
        deliveredDurationS: num_frames / fps,
      };
    }
    case "kwaivgi/kling-v2.1-master": {
      // Replicate Kling Master accepts duration ∈ {5, 10} and
      // aspect_ratio ∈ {16:9, 9:16, 1:1}. Snap both to the nearest legal
      // value rather than erroring — the schema-level enum is the user
      // contract, but Replicate rejects anything else.
      const duration = p.duration_s >= 8 ? 10 : 5;
      const aspect_ratio = klingAspect(p.aspect_ratio);
      return {
        input: {
          prompt: p.prompt,
          duration,
          aspect_ratio,
          ...(p.reference_image_url ? { start_image: p.reference_image_url } : {}),
        },
        deliveredDurationS: duration,
      };
    }
    case "google/veo-3-fast": {
      // Unreachable unless Vertex creds env is present and routing falls
      // through to the Replicate fallback. Kept for EVAL parity work.
      const duration = clamp(p.duration_s, 4, 8);
      return {
        input: {
          prompt: p.prompt,
          duration,
          aspect_ratio: p.aspect_ratio,
          resolution: "1080p",
          generate_audio: true,
          ...(p.reference_image_url ? { image: p.reference_image_url } : {}),
        },
        deliveredDurationS: duration,
      };
    }
    default:
      throw new Error(`unknown model slug: ${pin.slug}`);
  }
}

function extractOutputUrl(output: unknown): string {
  if (typeof output === "string") return output;
  if (Array.isArray(output) && typeof output[0] === "string") return output[0];
  if (output && typeof output === "object" && "url" in output) {
    const value = (output as { url: unknown }).url;
    if (typeof value === "string") return value;
    if (typeof value === "function") {
      const got = (value as () => unknown)();
      if (typeof got === "string") return got;
    }
  }
  throw new Error(`unexpected_replicate_output: ${JSON.stringify(output).slice(0, 200)}`);
}

async function downloadBytes(url: string, fetchFn: typeof fetch): Promise<Uint8Array> {
  const res = await fetchFn(url);
  if (!res.ok) throw new Error(`download_failed: ${res.status} ${res.statusText}`);
  const buf = await res.arrayBuffer();
  return new Uint8Array(buf);
}

function mapReplicateError(err: unknown): Error {
  if (err instanceof ReplicateRunError) {
    const msg = err.message.toLowerCase();
    if (msg.includes("rate") || msg.includes("429")) {
      return new Error(`replicate_rate_limit: ${err.message}`);
    }
    if (msg.includes("nsfw") || msg.includes("safety") || msg.includes("policy")) {
      return new Error(`content_policy_block: ${err.message}`);
    }
    if (msg.includes("cold") || msg.includes("timeout") || msg.includes("boot")) {
      return new Error(`model_cold_start_timeout: ${err.message}`);
    }
    return err;
  }
  return err instanceof Error ? err : new Error(String(err));
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, n));
}

// Kling Master only accepts 16:9, 9:16, 1:1. Fall back to 9:16 for 4:5 so a
// user request never hits a 422 from Replicate just because of aspect.
function klingAspect(requested: string): "16:9" | "9:16" | "1:1" {
  if (requested === "16:9" || requested === "9:16" || requested === "1:1") {
    return requested;
  }
  return "9:16";
}

// Wan 2.2 t2v/i2v fast hard-caps num_frames at 121. For 10 s output we pick
// a lower base fps and let `interpolate_output=true` carry the delivered
// clip up to 30 fps. Minimum fps kept at 8 to avoid perceptible base judder.
function wanFrameBudget(duration_s: number): { fps: number; num_frames: number } {
  // Wan 2.2 fast pins require 81 ≤ num_frames ≤ 121 and fps ∈ [8, 16].
  // Minimum deliverable duration is therefore 81/16 ≈ 5.06 s — shorter
  // user requests are rounded up to that floor.
  const MAX_FRAMES = 121;
  const MIN_FRAMES = 81;
  const fps = clamp(Math.floor(MAX_FRAMES / Math.max(1, duration_s)), 8, 16);
  const num_frames = clamp(Math.round(duration_s * fps), MIN_FRAMES, MAX_FRAMES);
  return { fps, num_frames };
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function cryptoSlug(): string {
  // crypto.randomUUID is available in modern Node and edge runtimes.
  return crypto.randomUUID();
}
