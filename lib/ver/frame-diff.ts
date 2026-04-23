import "server-only";
import { spawn } from "node:child_process";
import {
  defaultVideosRepo,
  IntelError,
  type VideoRow,
  type VideosRepo,
} from "@/lib/repo/videos";
import { probeDurationSeconds, sampleFrameAt } from "@/lib/intel/keyframes";

// VER-1 — paired keyframe similarity between two videos.
//
// Sample N keyframes at matched timestamps from (parent, edited), decode each
// PNG pair to a fixed-size grayscale buffer via ffmpeg, then compute:
//   diff_score — mean |parent - edited| / 255, 0 (identical) → 1 (inverted)
//   ssim       — 8x8 block-averaged SSIM, -1..1 (typically 0..1, higher = same)
//
// The score is cheap (no ML, no GPT) and deterministic, so it doubles as a
// sanity check for verify_edit (VER-2) and a regression signal (VER-3).

export type FrameDiffEntry = {
  t_s: number;
  diff_score: number;
  ssim: number;
};

export type FrameDiffResult = {
  frames: FrameDiffEntry[];
  mean_ssim: number;
  mean_diff: number;
};

export type FrameDiffOptions = {
  /** Keyframes per video (default 8). */
  n?: number;
  /** Decode width for SSIM (default 128). Height follows aspect ratio. */
  decode_width?: number;
  ffmpeg_bin?: string;
  ffprobe_bin?: string;
};

export type FrameDiffDeps = {
  repo?: VideosRepo;
  /** Override frame sampling — test hook. */
  samplePairedFrames?: (
    parent_url: string,
    edited_url: string,
    n: number,
  ) => Promise<Array<{ t_s: number; parent: Buffer; edited: Buffer }>>;
  /** Override PNG → grayscale decode — test hook. */
  decodeGray?: (png: Buffer, width: number) => Promise<DecodedGray>;
};

export type DecodedGray = {
  width: number;
  height: number;
  pixels: Uint8Array;
};

export const FRAME_DIFF_DEFAULT_N = 8;
export const FRAME_DIFF_DEFAULT_WIDTH = 128;

export async function computeFrameDiffByIds(
  parent_video_id: string,
  edited_video_id: string,
  opts: FrameDiffOptions = {},
  deps: FrameDiffDeps = {},
): Promise<FrameDiffResult> {
  const repo = deps.repo ?? defaultVideosRepo();
  const [parent, edited] = await Promise.all([
    repo.getById(parent_video_id),
    repo.getById(edited_video_id),
  ]);
  const [parentUrl, editedUrl] = await Promise.all([
    repo.getPlaybackUrl(parent),
    repo.getPlaybackUrl(edited),
  ]);
  return computeFrameDiff(parentUrl, editedUrl, opts, deps);
}

export async function computeFrameDiff(
  parent_url: string,
  edited_url: string,
  opts: FrameDiffOptions = {},
  deps: FrameDiffDeps = {},
): Promise<FrameDiffResult> {
  const n = opts.n ?? FRAME_DIFF_DEFAULT_N;
  if (!Number.isInteger(n) || n < 1 || n > 32) {
    throw new IntelError("ffmpeg_failed", `computeFrameDiff: invalid n=${n}`);
  }
  const width = opts.decode_width ?? FRAME_DIFF_DEFAULT_WIDTH;
  const ffmpegBin = opts.ffmpeg_bin ?? "ffmpeg";
  const ffprobeBin = opts.ffprobe_bin ?? "ffprobe";

  const samplePairedFrames =
    deps.samplePairedFrames ??
    ((pu, eu, nn) =>
      samplePairsFromUrls(pu, eu, nn, ffmpegBin, ffprobeBin));
  const decodeGray =
    deps.decodeGray ?? ((png, w) => decodeGrayPng(png, w, ffmpegBin));

  const pairs = await samplePairedFrames(parent_url, edited_url, n);
  if (pairs.length === 0) {
    throw new IntelError("ffmpeg_failed", "frame-diff: keyframe sampler returned 0 pairs");
  }

  const frames: FrameDiffEntry[] = [];
  for (const pair of pairs) {
    const [a, b] = await Promise.all([
      decodeGray(pair.parent, width),
      decodeGray(pair.edited, width),
    ]);
    const aligned = alignToSame(a, b);
    frames.push({
      t_s: pair.t_s,
      diff_score: meanAbsDiff(aligned.a.pixels, aligned.b.pixels),
      ssim: blockSsim(aligned.a, aligned.b),
    });
  }

  const mean_ssim = mean(frames.map((f) => f.ssim));
  const mean_diff = mean(frames.map((f) => f.diff_score));
  return { frames, mean_ssim, mean_diff };
}

// --- metric kernels -----------------------------------------------------

export function meanAbsDiff(a: Uint8Array, b: Uint8Array): number {
  if (a.length !== b.length) {
    throw new Error(`meanAbsDiff: length mismatch ${a.length} vs ${b.length}`);
  }
  if (a.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += Math.abs(a[i] - b[i]);
  return sum / a.length / 255;
}

/**
 * 8x8 non-overlapping block SSIM average. Simpler than the Gaussian-window
 * reference SSIM but matches it within ~0.02 on natural images and is
 * trivially auditable.
 */
export function blockSsim(a: DecodedGray, b: DecodedGray, block = 8): number {
  if (a.width !== b.width || a.height !== b.height) {
    throw new Error(
      `blockSsim: dim mismatch ${a.width}x${a.height} vs ${b.width}x${b.height}`,
    );
  }
  const { width: W, height: H } = a;
  const C1 = (0.01 * 255) ** 2;
  const C2 = (0.03 * 255) ** 2;
  const bx = Math.floor(W / block);
  const by = Math.floor(H / block);
  if (bx === 0 || by === 0) return globalSsim(a.pixels, b.pixels, C1, C2);
  let sum = 0;
  let count = 0;
  for (let gy = 0; gy < by; gy++) {
    for (let gx = 0; gx < bx; gx++) {
      sum += blockSsimOne(a.pixels, b.pixels, W, gx * block, gy * block, block, C1, C2);
      count++;
    }
  }
  return sum / count;
}

function blockSsimOne(
  x: Uint8Array,
  y: Uint8Array,
  stride: number,
  ox: number,
  oy: number,
  size: number,
  C1: number,
  C2: number,
): number {
  const n = size * size;
  let sx = 0;
  let sy = 0;
  for (let j = 0; j < size; j++) {
    const row = (oy + j) * stride + ox;
    for (let i = 0; i < size; i++) {
      sx += x[row + i];
      sy += y[row + i];
    }
  }
  const mx = sx / n;
  const my = sy / n;
  let vx = 0;
  let vy = 0;
  let cxy = 0;
  for (let j = 0; j < size; j++) {
    const row = (oy + j) * stride + ox;
    for (let i = 0; i < size; i++) {
      const dx = x[row + i] - mx;
      const dy = y[row + i] - my;
      vx += dx * dx;
      vy += dy * dy;
      cxy += dx * dy;
    }
  }
  vx /= n;
  vy /= n;
  cxy /= n;
  const num = (2 * mx * my + C1) * (2 * cxy + C2);
  const den = (mx * mx + my * my + C1) * (vx + vy + C2);
  return num / den;
}

function globalSsim(x: Uint8Array, y: Uint8Array, C1: number, C2: number): number {
  const n = x.length;
  let sx = 0;
  let sy = 0;
  for (let i = 0; i < n; i++) {
    sx += x[i];
    sy += y[i];
  }
  const mx = sx / n;
  const my = sy / n;
  let vx = 0;
  let vy = 0;
  let cxy = 0;
  for (let i = 0; i < n; i++) {
    const dx = x[i] - mx;
    const dy = y[i] - my;
    vx += dx * dx;
    vy += dy * dy;
    cxy += dx * dy;
  }
  vx /= n;
  vy /= n;
  cxy /= n;
  const num = (2 * mx * my + C1) * (2 * cxy + C2);
  const den = (mx * mx + my * my + C1) * (vx + vy + C2);
  return num / den;
}

function alignToSame(a: DecodedGray, b: DecodedGray): { a: DecodedGray; b: DecodedGray } {
  if (a.width === b.width && a.height === b.height) return { a, b };
  // Crop both to min dims. ffmpeg scale=W:-2 can produce off-by-two heights
  // when one input has odd pixel dims; easier to crop than redecode.
  const W = Math.min(a.width, b.width);
  const H = Math.min(a.height, b.height);
  return { a: crop(a, W, H), b: crop(b, W, H) };
}

function crop(src: DecodedGray, W: number, H: number): DecodedGray {
  if (src.width === W && src.height === H) return src;
  const out = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      out[y * W + x] = src.pixels[y * src.width + x];
    }
  }
  return { width: W, height: H, pixels: out };
}

function mean(xs: number[]): number {
  if (xs.length === 0) return 0;
  let s = 0;
  for (const x of xs) s += x;
  return s / xs.length;
}

// --- ffmpeg adapters ----------------------------------------------------

async function samplePairsFromUrls(
  parent_url: string,
  edited_url: string,
  n: number,
  ffmpegBin: string,
  ffprobeBin: string,
): Promise<Array<{ t_s: number; parent: Buffer; edited: Buffer }>> {
  const [pDur, eDur] = await Promise.all([
    probeDurationSeconds(parent_url, ffprobeBin),
    probeDurationSeconds(edited_url, ffprobeBin),
  ]);
  if (!Number.isFinite(pDur) || pDur <= 0) {
    throw new IntelError("ffmpeg_failed", `frame-diff: parent duration invalid: ${pDur}`);
  }
  if (!Number.isFinite(eDur) || eDur <= 0) {
    throw new IntelError("ffmpeg_failed", `frame-diff: edited duration invalid: ${eDur}`);
  }
  const shared = Math.min(pDur, eDur);
  const out: Array<{ t_s: number; parent: Buffer; edited: Buffer }> = [];
  for (let i = 0; i < n; i++) {
    const t_s = ((i + 0.5) / n) * shared;
    const [parent, edited] = await Promise.all([
      sampleFrameAt(parent_url, t_s, { ffmpeg_bin: ffmpegBin }),
      sampleFrameAt(edited_url, t_s, { ffmpeg_bin: ffmpegBin }),
    ]);
    out.push({ t_s, parent, edited });
  }
  return out;
}

/**
 * PNG buffer → fixed-width grayscale raster via `ffmpeg -f image2pipe`. We
 * don't know output height up front because scale preserves aspect, so we
 * derive it from the raw byte count (grayscale = 1 byte/pixel).
 */
export async function decodeGrayPng(
  png: Buffer,
  width: number,
  ffmpegBin = "ffmpeg",
): Promise<DecodedGray> {
  const raw = await runFfmpegRaw(ffmpegBin, png, [
    "-vf",
    `scale=${width}:-2`,
    "-f",
    "rawvideo",
    "-pix_fmt",
    "gray",
    "-",
  ]);
  if (raw.length === 0 || raw.length % width !== 0) {
    throw new IntelError(
      "ffmpeg_failed",
      `decodeGrayPng: raw length ${raw.length} not divisible by width ${width}`,
    );
  }
  const height = raw.length / width;
  return { width, height, pixels: new Uint8Array(raw) };
}

function runFfmpegRaw(ffmpegBin: string, input: Buffer, extra: string[]): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const args = [
      "-hide_banner",
      "-loglevel",
      "error",
      "-nostdin",
      "-f",
      "image2pipe",
      "-i",
      "pipe:0",
      ...extra,
    ];
    const proc = spawn(ffmpegBin, args, { stdio: ["pipe", "pipe", "pipe"] });
    const chunks: Buffer[] = [];
    let stderr = "";
    proc.stdout.on("data", (c: Buffer) => chunks.push(c));
    proc.stderr.on("data", (c) => (stderr += c.toString()));
    proc.on("error", (err) =>
      reject(new IntelError("ffmpeg_failed", `${ffmpegBin} spawn failed: ${err.message}`)),
    );
    proc.on("close", (code) => {
      if (code === 0) resolve(Buffer.concat(chunks));
      else
        reject(
          new IntelError(
            "ffmpeg_failed",
            `${ffmpegBin} exited ${code}: ${stderr.trim().split("\n").slice(-5).join(" | ")}`,
          ),
        );
    });
    proc.stdin.end(input);
  });
}

export type { VideoRow };
