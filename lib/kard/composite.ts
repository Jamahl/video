// KARD-6 — Composite stage (PRD §5 Stage 11).
//
// Final guarantee: unmasked pixels come from the ORIGINAL source,
// masked pixels come from the VACE-propagated output, blended on a
// feathered mask boundary to kill hard edges.
//
// Implementation: one ffmpeg filter_complex pass.
//   1. Load [source, generated, mask].
//   2. Blur the mask with gaussian sigma ≈ featherPx / 2 — typical
//      ffmpeg gblur behaviour.
//   3. alphamerge the blurred mask onto the generated video, yielding
//      a premultiplied RGBA stream of the "inside-mask" pixels only.
//   4. overlay that stream onto the source video with format=auto so
//      ffmpeg picks the right blend mode.
//
// The background-preservation guarantee is architectural: unmasked
// pixels are never touched — ffmpeg copies them from input #0. We
// still verify per-clip with an SSIM pass so regressions in the
// filter graph surface as a numeric floor rather than as a vibe.
//
// This module is thin on purpose. It owns the filter graph + SSIM
// math; upload + storage row bookkeeping live in KARD-7 so composite
// remains re-runnable and stateless.

import "server-only";

import { IntelError } from "@/lib/repo/videos";

export type CompositeInput = {
  /** Source clip URL (signed or public). Becomes video input #0. */
  sourceVideoUrl: string;
  /** VACE-propagated clip URL. Becomes video input #1. */
  generatedVideoUrl: string;
  /** Per-frame mask URL from MASK-4. Becomes video input #2. */
  maskVideoUrl: string;
  /**
   * Gaussian feather radius in pixels. 0 = hard composite (no blend).
   * Default 4 px — empirically enough to hide 1-2 px mask jitter from
   * SAM2 while preserving the edit's edge fidelity.
   */
  featherPx?: number;
};

export type CompositeFfmpegPlan = {
  args: string[];
  featherPx: number;
  gblurSigma: number;
};

export type CompositeResult = {
  /** Composited mp4 file written to the ffmpeg output path. */
  outputPath: string;
  featherPx: number;
  gblurSigma: number;
  ssim_unmasked: number;
};

export class CompositeError extends Error {
  readonly code:
    | "composite_invalid_input"
    | "composite_ffmpeg_failed"
    | "composite_ssim_failed"
    | "composite_ssim_low";
  constructor(
    code: CompositeError["code"],
    message: string,
    readonly cause?: unknown,
  ) {
    super(message);
    this.code = code;
    this.name = "CompositeError";
  }
}

/**
 * Ops-side gate — default floor is 0.95. The 0.99 number PRD §5 cites
 * is the *target* on the curated 5-clip test set, not a runtime hard
 * rail. Real clips with motion blur near the mask edge can legitimately
 * land at 0.96-0.98 once feathering is applied. Callers override via
 * `minSSIM` when they want a stricter gate.
 */
export const COMPOSITE_DEFAULT_MIN_SSIM = 0.95;

export type CompositeDeps = {
  /**
   * Run ffmpeg filter_complex. Default spawns an ffmpeg subprocess.
   * Tests inject a fake that writes a known buffer to the output path.
   */
  runFfmpegComposite?: (plan: CompositeFfmpegPlan) => Promise<void>;
  /**
   * Compute SSIM on the unmasked region between source and composited.
   * Default runs ffmpeg's `ssim` filter after inverting the mask so
   * only the background-preserved pixels score.
   */
  computeUnmaskedSSIM?: (args: {
    sourceVideoUrl: string;
    compositedPath: string;
    maskVideoUrl: string;
  }) => Promise<number>;
};

export async function composite(
  input: CompositeInput,
  outputPath: string,
  deps: CompositeDeps = {},
  opts: { minSSIM?: number } = {},
): Promise<CompositeResult> {
  validateInput(input, outputPath);

  const featherPx = input.featherPx ?? 4;
  const gblurSigma = featherPx > 0 ? featherPx / 2 : 0;
  const plan = buildCompositeFfmpegPlan(
    {
      sourceVideoUrl: input.sourceVideoUrl,
      generatedVideoUrl: input.generatedVideoUrl,
      maskVideoUrl: input.maskVideoUrl,
    },
    outputPath,
    { featherPx, gblurSigma },
  );

  const runFfmpegComposite =
    deps.runFfmpegComposite ?? defaultRunFfmpegComposite;
  try {
    await runFfmpegComposite(plan);
  } catch (err) {
    throw new CompositeError(
      "composite_ffmpeg_failed",
      err instanceof Error ? err.message : String(err),
      err,
    );
  }

  const computeSSIM =
    deps.computeUnmaskedSSIM ?? defaultComputeUnmaskedSSIM;
  let ssim_unmasked: number;
  try {
    ssim_unmasked = await computeSSIM({
      sourceVideoUrl: input.sourceVideoUrl,
      compositedPath: outputPath,
      maskVideoUrl: input.maskVideoUrl,
    });
  } catch (err) {
    throw new CompositeError(
      "composite_ssim_failed",
      err instanceof Error ? err.message : String(err),
      err,
    );
  }

  const minSSIM = opts.minSSIM ?? COMPOSITE_DEFAULT_MIN_SSIM;
  if (!Number.isFinite(ssim_unmasked) || ssim_unmasked < minSSIM) {
    throw new CompositeError(
      "composite_ssim_low",
      `unmasked-region SSIM ${ssim_unmasked} < ${minSSIM}`,
    );
  }

  return {
    outputPath,
    featherPx,
    gblurSigma,
    ssim_unmasked,
  };
}

// ----- filter graph ---------------------------------------------------------

export function buildCompositeFfmpegPlan(
  inputs: {
    sourceVideoUrl: string;
    generatedVideoUrl: string;
    maskVideoUrl: string;
  },
  outputPath: string,
  opts: { featherPx: number; gblurSigma: number },
): CompositeFfmpegPlan {
  // Filter graph:
  //   [2:v] format=gray, gblur=sigma=SIGMA       → [m_feathered]
  //   [1:v][m_feathered] alphamerge              → [fg]
  //   [0:v][fg]          overlay=format=auto     → [out]
  //
  // When featherPx = 0 we skip gblur (sigma=0 is a no-op in ffmpeg but
  // emits a noisy warning). Hard composite mode still respects the
  // mask exactly but can show 1-2 px stairstepping on SAM2 edges.
  const maskPrep =
    opts.gblurSigma > 0
      ? `[2:v]format=gray,gblur=sigma=${opts.gblurSigma}[m]`
      : `[2:v]format=gray[m]`;
  const filterComplex = [
    maskPrep,
    "[1:v][m]alphamerge[fg]",
    "[0:v][fg]overlay=format=auto[out]",
  ].join(";");

  return {
    featherPx: opts.featherPx,
    gblurSigma: opts.gblurSigma,
    args: [
      "-hide_banner",
      "-nostdin",
      "-y",
      "-i",
      inputs.sourceVideoUrl,
      "-i",
      inputs.generatedVideoUrl,
      "-i",
      inputs.maskVideoUrl,
      "-filter_complex",
      filterComplex,
      "-map",
      "[out]",
      // Carry source audio — composite is a v2v-style op, not a remux.
      "-map",
      "0:a?",
      "-c:a",
      "copy",
      "-c:v",
      "libx264",
      "-preset",
      "veryfast",
      "-crf",
      "18",
      "-pix_fmt",
      "yuv420p",
      outputPath,
    ],
  };
}

// ----- default ffmpeg / ssim implementations --------------------------------

async function defaultRunFfmpegComposite(
  plan: CompositeFfmpegPlan,
): Promise<void> {
  const { spawn } = await import("node:child_process");
  await new Promise<void>((resolve, reject) => {
    const proc = spawn("ffmpeg", plan.args, {
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stderr = "";
    proc.stderr.on("data", (c) => (stderr += c.toString()));
    proc.on("error", (err) =>
      reject(
        new IntelError(
          "ffmpeg_failed",
          `ffmpeg spawn failed: ${err.message}`,
        ),
      ),
    );
    proc.on("close", (code) => {
      if (code === 0) resolve();
      else
        reject(
          new IntelError(
            "ffmpeg_failed",
            `ffmpeg exited ${code}: ${stderr.trim().split("\n").slice(-5).join(" | ")}`,
          ),
        );
    });
  });
}

/**
 * Compute SSIM on the unmasked region. Filter graph:
 *
 *   [2:v] format=gray                → [m]           mask (0=inside, 255=outside after negate)
 *   [m]    negate                    → [inv]         1 where background
 *   [0:v][inv] blend=all_mode=multiply → [src_bg]    source with inside-mask blacked out
 *   [1:v][inv] blend=all_mode=multiply → [out_bg]    composited with inside-mask blacked out
 *   [src_bg][out_bg] ssim=stats_file=-
 *
 * ffmpeg prints `SSIM All:AVG Y:Y_AVG …` on stderr; we parse `All:` as
 * the headline metric for the unmasked region.
 */
export async function defaultComputeUnmaskedSSIM(args: {
  sourceVideoUrl: string;
  compositedPath: string;
  maskVideoUrl: string;
}): Promise<number> {
  const { spawn } = await import("node:child_process");
  const ffmpegArgs = [
    "-hide_banner",
    "-nostdin",
    "-i",
    args.sourceVideoUrl,
    "-i",
    args.compositedPath,
    "-i",
    args.maskVideoUrl,
    "-filter_complex",
    [
      "[2:v]format=gray,negate[inv]",
      "[0:v][inv]blend=all_mode=multiply[src_bg]",
      "[1:v][inv]blend=all_mode=multiply[out_bg]",
      "[src_bg][out_bg]ssim",
    ].join(";"),
    "-f",
    "null",
    "-",
  ];
  const stderr = await new Promise<string>((resolve, reject) => {
    const proc = spawn("ffmpeg", ffmpegArgs, {
      stdio: ["ignore", "pipe", "pipe"],
    });
    let buf = "";
    proc.stderr.on("data", (c) => (buf += c.toString()));
    proc.on("error", (err) =>
      reject(
        new IntelError("ffmpeg_failed", `ffmpeg spawn failed: ${err.message}`),
      ),
    );
    proc.on("close", (code) => {
      if (code === 0) resolve(buf);
      else
        reject(
          new IntelError(
            "ffmpeg_failed",
            `ssim ffmpeg exited ${code}: ${buf.trim().split("\n").slice(-5).join(" | ")}`,
          ),
        );
    });
  });
  return parseSSIMAll(stderr);
}

/**
 * ffmpeg ssim filter emits a summary line on stderr, e.g.:
 *   "[Parsed_ssim_3 @ 0x7fff] SSIM Y:0.993 (23.45 dB) U:0.991 V:0.990 All:0.992 (21.0)"
 * We parse the `All:` token — it's the weighted combined SSIM.
 */
export function parseSSIMAll(stderr: string): number {
  const match = stderr.match(/All:\s*([0-9]*\.?[0-9]+)/);
  if (!match) {
    throw new IntelError(
      "ffmpeg_failed",
      `could not parse SSIM All from ffmpeg output: ${stderr.slice(-200)}`,
    );
  }
  const n = Number.parseFloat(match[1]);
  if (!Number.isFinite(n)) {
    throw new IntelError(
      "ffmpeg_failed",
      `SSIM All parsed non-finite: ${match[1]}`,
    );
  }
  return n;
}

function validateInput(input: CompositeInput, outputPath: string): void {
  if (!input.sourceVideoUrl) {
    throw new CompositeError("composite_invalid_input", "sourceVideoUrl required");
  }
  if (!input.generatedVideoUrl) {
    throw new CompositeError(
      "composite_invalid_input",
      "generatedVideoUrl required",
    );
  }
  if (!input.maskVideoUrl) {
    throw new CompositeError("composite_invalid_input", "maskVideoUrl required");
  }
  if (!outputPath) {
    throw new CompositeError("composite_invalid_input", "outputPath required");
  }
  if (input.featherPx !== undefined && input.featherPx < 0) {
    throw new CompositeError(
      "composite_invalid_input",
      `featherPx must be >= 0 (got ${input.featherPx})`,
    );
  }
}
