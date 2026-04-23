import "server-only";

import { replicate } from "@/lib/clients/replicate";
import { log } from "@/lib/log";
import { modelId, REPLICATE_MODELS } from "@/lib/mask/versions";

// MASK-3: RobustVideoMatting edge refinement.
//
// `arielreplicate/robust_video_matting` is end-to-end on the source video and
// does NOT consume an input mask. We still accept `maskVideoUrl` in the
// wrapper signature — the boss wired it that way so MASK-4's fusion stage
// can drive SAM2's object selection × RVM's soft-edged matte through a
// single call site. This wrapper records `maskVideoUrl` in the result for
// downstream consumers but does not feed it to Replicate.

export const RVM_OUTPUT_TYPES = [
  "alpha-mask",
  "foreground-mask",
  "green-screen",
] as const;
export type RvmOutputType = (typeof RVM_OUTPUT_TYPES)[number];

export type RefineMatteInput = {
  /** Source video URL (signed or public). RVM runs on this end-to-end. */
  videoUrl: string;
  /**
   * Optional binary mask from MASK-2. Not consumed by the Replicate model —
   * forwarded in the result so MASK-4 can fuse it with the refined matte.
   */
  maskVideoUrl?: string;
  /**
   * Matte flavour. Defaults to "alpha-mask" (soft-edged single-channel
   * matte, what KARD-6 compositor wants). "green-screen" returns the source
   * composited onto green. "foreground-mask" returns a hard binary matte.
   */
  outputType?: RvmOutputType;
};

export type RefineMatteResult = {
  /** Replicate CDN URL for the refined matte. ~24 h TTL. MASK-4 mirrors to `masks` bucket. */
  matteUrl: string;
  /** Echoes back the SAM2 mask URL for fusion downstream (may be undefined). */
  maskVideoUrl?: string;
  outputType: RvmOutputType;
  modelRef: string;
  modelVersion: string;
};

export class RvmError extends Error {
  readonly code = "rvm_api_failed";
  constructor(
    message: string,
    readonly cause?: unknown,
  ) {
    super(message);
    this.name = "RvmError";
  }
}

export type RefineMatteDeps = {
  /**
   * Swap the Replicate call in tests. Matches the signature of
   * `replicate().run(ref, { input })`. Must return the raw Replicate output
   * (string URL, FileOutput, or array of either).
   */
  runModel?: (ref: string, opts: { input: object }) => Promise<unknown>;
};

/**
 * Run RVM on `videoUrl`; return the refined matte URL.
 *
 * Throws `RvmError` on Replicate failure or empty output.
 */
export async function refineMatte(
  input: RefineMatteInput,
  deps: RefineMatteDeps = {},
): Promise<RefineMatteResult> {
  if (!input.videoUrl) throw new RvmError("videoUrl required");
  const outputType: RvmOutputType = input.outputType ?? "alpha-mask";
  if (!RVM_OUTPUT_TYPES.includes(outputType)) {
    throw new RvmError(`invalid outputType: ${String(outputType)}`);
  }

  const runModel = deps.runModel ?? defaultRunModel;
  const ref = modelId("rvm");

  let raw: unknown;
  try {
    raw = await runModel(ref, {
      input: {
        input_video: input.videoUrl,
        output_type: outputType,
      },
    });
  } catch (err) {
    throw new RvmError("replicate.run failed", err);
  }

  const matteUrl = coerceOutputUrl(raw);
  if (!matteUrl) throw new RvmError("replicate returned no matte url");

  log.info(
    {
      videoUrl: input.videoUrl,
      outputType,
      matteUrl,
      hasMaskInput: Boolean(input.maskVideoUrl),
    },
    "rvm: matte produced",
  );

  return {
    matteUrl,
    maskVideoUrl: input.maskVideoUrl,
    outputType,
    modelRef: ref,
    modelVersion: REPLICATE_MODELS.rvm.version,
  };
}

/**
 * Normalize Replicate's possible output shapes for this model
 * (string | string[] | FileOutput | FileOutput[]) into a single URL.
 *
 * Kept exported + pure so tests cover both `.url()` method and `.url` string
 * variants the SDK can emit depending on cog + `useFileOutput` config.
 */
export function coerceOutputUrl(raw: unknown): string | null {
  if (raw == null) return null;
  if (typeof raw === "string") return raw;
  if (Array.isArray(raw)) {
    for (const item of raw) {
      const u = coerceOutputUrl(item);
      if (u) return u;
    }
    return null;
  }
  if (typeof raw === "object") {
    const r = raw as Record<string, unknown>;
    if (typeof r.url === "function") {
      try {
        const out = (r.url as () => unknown)();
        if (out instanceof URL) return out.toString();
        if (typeof out === "string") return out;
        return null;
      } catch {
        return null;
      }
    }
    if (typeof r.url === "string") return r.url;
    if (typeof r.output === "string") return r.output;
  }
  return null;
}

async function defaultRunModel(
  ref: string,
  opts: { input: object },
): Promise<unknown> {
  return replicate().run(ref as `${string}/${string}:${string}`, opts);
}
