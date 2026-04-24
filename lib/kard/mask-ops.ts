// KARD-11 — mask operations.
//
// replace_background flips the mask polarity: mask_object gives us
// the SUBJECT (everything we want to preserve), but Flux Kontext,
// VACE, and our composite step all expect inside-mask = "pixels to
// change". So we invert once, up front, then hand the inverted
// matte to every downstream stage.
//
// The inversion is a 1-filter ffmpeg pass (`negate`) — cheap enough
// to run inline inside the masking stage of runEditRegion without
// emitting its own user-visible stage.

import "server-only";

import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { BUCKETS } from "@/lib/clients/supabase";
import {
  getSignedUrl as realGetSignedUrl,
  uploadObject as realUploadObject,
  type UploadResult,
} from "@/lib/storage";
import { IntelError } from "@/lib/repo/videos";

export type InvertMaskVideoInput = {
  maskVideoUrl: string;
  video_id: string;
  /** Usually ctx.job_id — lets us namespace scratch uploads by job. */
  job_id: string;
};

export type InvertMaskVideoResult = {
  /** Signed URL to the inverted matte, ready for Flux/VACE/composite. */
  maskVideoUrl: string;
  storageKey: string;
};

export class MaskOpsError extends Error {
  readonly code:
    | "mask_invert_failed"
    | "mask_invert_invalid_input";
  constructor(
    code: MaskOpsError["code"],
    message: string,
    readonly cause?: unknown,
  ) {
    super(message);
    this.code = code;
    this.name = "MaskOpsError";
  }
}

export type InvertMaskVideoDeps = {
  /** Run ffmpeg on the given src → output path. Default spawns ffmpeg. */
  runFfmpegInvert?: (srcUrl: string, outputPath: string) => Promise<void>;
  /** Upload the inverted matte to the masks bucket. */
  upload?: typeof realUploadObject;
  /** Sign a path in the masks bucket. */
  sign?: (bucket: string, path: string) => Promise<string>;
  /** Provision a temp dir (default os.tmpdir) */
  makeTempDir?: () => Promise<string>;
  cleanupTempDir?: (dir: string) => Promise<void>;
  /** Read the output file as bytes. Default fs.readFile. */
  readFile?: (path: string) => Promise<Uint8Array>;
};

/**
 * Invert a mask video. Uses ffmpeg's `negate` filter on the Y plane —
 * 0 → 255 and vice versa — so an alpha matte whose subject was 255
 * becomes 0 where the subject is, 255 in the background.
 */
export async function invertMaskVideo(
  input: InvertMaskVideoInput,
  deps: InvertMaskVideoDeps = {},
): Promise<InvertMaskVideoResult> {
  if (!input.maskVideoUrl) {
    throw new MaskOpsError("mask_invert_invalid_input", "maskVideoUrl required");
  }
  if (!input.video_id) {
    throw new MaskOpsError("mask_invert_invalid_input", "video_id required");
  }
  if (!input.job_id) {
    throw new MaskOpsError("mask_invert_invalid_input", "job_id required");
  }

  const runFfmpegInvert = deps.runFfmpegInvert ?? defaultRunFfmpegInvert;
  const upload = deps.upload ?? realUploadObject;
  const sign =
    deps.sign ??
    ((bucket: string, path: string) => realGetSignedUrl(bucket as never, path));
  const makeTempDir = deps.makeTempDir ?? defaultMakeTempDir;
  const cleanupTempDir = deps.cleanupTempDir ?? defaultCleanup;
  const readFileFn = deps.readFile ?? defaultReadFile;

  const tempDir = await makeTempDir();
  try {
    const outputPath = join(tempDir, "inverted.mp4");
    try {
      await runFfmpegInvert(input.maskVideoUrl, outputPath);
    } catch (err) {
      throw new MaskOpsError(
        "mask_invert_failed",
        err instanceof Error ? err.message : String(err),
        err,
      );
    }

    const bytes = await readFileFn(outputPath);
    const storagePath = `${input.video_id}/inverted/${input.job_id}.mp4`;
    const uploaded: UploadResult = await upload(
      BUCKETS.masks,
      storagePath,
      bytes,
      { contentType: "video/mp4", upsert: true },
    );
    const signedUrl = await sign(BUCKETS.masks, uploaded.path);
    return { maskVideoUrl: signedUrl, storageKey: uploaded.storageKey };
  } finally {
    await cleanupTempDir(tempDir).catch(() => {});
  }
}

export function buildInvertFfmpegArgs(srcUrl: string, outputPath: string): string[] {
  // `negate` inverts each colour channel — on a single-plane alpha
  // matte this is exactly the polarity flip we want. yuv420p + libx264
  // keep the output playable by every downstream tool.
  return [
    "-hide_banner",
    "-nostdin",
    "-y",
    "-i",
    srcUrl,
    "-vf",
    "negate",
    "-c:v",
    "libx264",
    "-preset",
    "veryfast",
    "-crf",
    "18",
    "-pix_fmt",
    "yuv420p",
    "-an",
    outputPath,
  ];
}

async function defaultRunFfmpegInvert(
  srcUrl: string,
  outputPath: string,
): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const proc = spawn("ffmpeg", buildInvertFfmpegArgs(srcUrl, outputPath), {
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stderr = "";
    proc.stderr.on("data", (c) => (stderr += c.toString()));
    proc.on("error", (err) =>
      reject(
        new IntelError("ffmpeg_failed", `ffmpeg spawn failed: ${err.message}`),
      ),
    );
    proc.on("close", (code) => {
      if (code === 0) resolve();
      else
        reject(
          new IntelError(
            "ffmpeg_failed",
            `ffmpeg negate exited ${code}: ${stderr.trim().split("\n").slice(-5).join(" | ")}`,
          ),
        );
    });
  });
}

async function defaultMakeTempDir(): Promise<string> {
  return mkdtemp(join(tmpdir(), "kard-invert-"));
}

async function defaultCleanup(dir: string): Promise<void> {
  await rm(dir, { recursive: true, force: true });
}

async function defaultReadFile(path: string): Promise<Uint8Array> {
  return readFile(path);
}
