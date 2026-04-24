// DET-1: ffmpeg worker primitive.
// Pure Node runner used by every DET handler. Downloads signed-URL inputs
// into a scratch dir, shells ffmpeg with the caller's arg vector, uploads
// each named output to a Supabase bucket, returns fresh signed URLs.
//
// No Trigger.dev dependency here — trigger/det-ffmpeg.ts wraps this for the
// long-job path. Kept pure-Node so DET-2..DET-11 can reuse inside tests.

import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createWriteStream, createReadStream } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { Readable } from "node:stream";

import ffmpegStaticPath from "ffmpeg-static";

import {
  BUCKETS,
  SIGNED_URL_TTL_SECONDS,
  supabaseServer,
  type BucketName,
} from "@/lib/clients/supabase";
import type { LongJobMessage } from "@/lib/tools/types";

export type FfmpegInput = {
  /**
   * Signed URL to download, `file://<abs>` for a local file, or empty when
   * `content` is supplied. Ignored when `content` is set.
   */
  url?: string;
  /** Filename inside the ffmpeg working directory, e.g. "in0.mp4". */
  name: string;
  /**
   * Inline content written verbatim into the workdir under `name`. Use for
   * generated artifacts like ASS subtitle files that don't come from storage.
   * Takes priority over `url`.
   */
  content?: string | Buffer | Uint8Array;
};

export type FfmpegOutput = {
  /** Filename ffmpeg will produce inside the working directory. */
  name: string;
  /** Supabase bucket to upload into. Typically BUCKETS.videos. */
  bucket: BucketName;
  /** Object key within the bucket. Caller picks (e.g. "<video_id>/trim-abc.mp4"). */
  storage_key: string;
  /** Content-Type stored on the object; defaults to video/mp4. */
  content_type?: string;
};

export type FfmpegResultOutput = FfmpegOutput & {
  signed_url: string;
  size_bytes: number;
};

export type FfmpegResult = {
  outputs: FfmpegResultOutput[];
  stderr: string;
  duration_ms: number;
};

export type EmitEvent = (msg: LongJobMessage) => void | Promise<void>;

export type RunFfmpegDeps = {
  /** Override ffmpeg binary path. Default: bundled ffmpeg-static. */
  ffmpegPath?: string;
  /** Override downloader (useful for tests). Default: signed-URL fetch. */
  download?: (url: string, dst: string) => Promise<void>;
  /** Override uploader. Default: supabase service-role upload. */
  upload?: (bucket: BucketName, key: string, src: string, contentType: string) => Promise<void>;
  /** Override signer. Default: supabase service-role createSignedUrl. */
  sign?: (bucket: BucketName, key: string, ttlSeconds: number) => Promise<string>;
};

export type RunFfmpegOptions = {
  /** Deps injection point for tests / alternate storage. */
  deps?: RunFfmpegDeps;
  /** If provided, runFfmpeg emits LongJobMessage events per stage. */
  emit?: EmitEvent;
  /** Job/tool identifiers used in emitted events. */
  job_id?: string;
  tool_name?: string;
  /** TTL for returned signed URLs. Default: playback TTL (1 h). */
  signed_url_ttl_seconds?: number;
  /** Abort signal — kills the ffmpeg process on abort. */
  signal?: AbortSignal;
};

const DEFAULT_FFMPEG_TIMEOUT_MS = 10 * 60 * 1000;

/**
 * Run ffmpeg inside a scratch directory.
 *
 * `args` is passed literally to ffmpeg. The caller references input/output
 * files by the `name` fields declared in `inputs` / `outputs`. Example:
 *
 *     runFfmpeg(
 *       ["-y", "-i", "in.mp4", "-t", "3", "-c", "copy", "out.mp4"],
 *       [{ url, name: "in.mp4" }],
 *       [{ name: "out.mp4", bucket: "videos", storage_key: "abc/trim.mp4" }],
 *     )
 */
export async function runFfmpeg(
  args: string[],
  inputs: FfmpegInput[],
  outputs: FfmpegOutput[],
  opts: RunFfmpegOptions = {},
): Promise<FfmpegResult> {
  const started = Date.now();
  const ffmpegPath = opts.deps?.ffmpegPath ?? ffmpegStaticPath;
  if (!ffmpegPath) {
    throw new Error("ffmpeg binary unavailable (ffmpeg-static returned null)");
  }

  const download = opts.deps?.download ?? defaultDownload;
  const upload = opts.deps?.upload ?? defaultUpload;
  const sign = opts.deps?.sign ?? defaultSign;
  const ttl = opts.signed_url_ttl_seconds ?? SIGNED_URL_TTL_SECONDS.playback;

  const emit = opts.emit ?? (() => undefined);
  const tool_name = opts.tool_name ?? "ffmpeg";
  const job_id = opts.job_id ?? "";

  const workdir = await mkdtemp(join(tmpdir(), "det-ffmpeg-"));

  try {
    await emit({ job_id, tool_name, event: "started", ts: now() });

    await emit({
      job_id,
      tool_name,
      event: "stage",
      stage: "download",
      message: `Downloading ${inputs.length} input(s)`,
      ts: now(),
    });
    for (const input of inputs) {
      const dst = join(workdir, input.name);
      if (input.content !== undefined) {
        await writeFile(
          dst,
          typeof input.content === "string"
            ? input.content
            : Buffer.isBuffer(input.content)
            ? input.content
            : Buffer.from(input.content),
        );
        continue;
      }
      if (!input.url) {
        throw new Error(`runFfmpeg: input ${input.name} has neither url nor content`);
      }
      await download(input.url, dst);
    }

    await emit({
      job_id,
      tool_name,
      event: "stage",
      stage: "running",
      message: `ffmpeg ${args.join(" ")}`,
      ts: now(),
    });
    const stderr = await execFfmpeg(ffmpegPath, args, workdir, opts.signal);

    await emit({
      job_id,
      tool_name,
      event: "stage",
      stage: "upload",
      message: `Uploading ${outputs.length} output(s)`,
      ts: now(),
    });
    const resultOutputs: FfmpegResultOutput[] = [];
    for (const output of outputs) {
      const src = join(workdir, output.name);
      const size_bytes = (await stat(src)).size;
      const contentType = output.content_type ?? guessContentType(output.name);
      await upload(output.bucket, output.storage_key, src, contentType);
      const signed_url = await sign(output.bucket, output.storage_key, ttl);
      resultOutputs.push({ ...output, signed_url, size_bytes });
    }

    const duration_ms = Date.now() - started;
    await emit({
      job_id,
      tool_name,
      event: "completed",
      message: `ffmpeg ok in ${duration_ms}ms`,
      payload: { duration_ms, outputs: resultOutputs.map((o) => o.storage_key) },
      ts: now(),
    });

    return { outputs: resultOutputs, stderr, duration_ms };
  } catch (err) {
    await emit({
      job_id,
      tool_name,
      event: "failed",
      message: err instanceof Error ? err.message : String(err),
      ts: now(),
    });
    throw err;
  } finally {
    await rm(workdir, { recursive: true, force: true });
  }
}

function execFfmpeg(
  ffmpegPath: string,
  args: string[],
  cwd: string,
  signal: AbortSignal | undefined,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const proc = spawn(ffmpegPath, args, {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
    });

    const timeout = setTimeout(() => {
      proc.kill("SIGKILL");
      reject(new Error(`ffmpeg timed out after ${DEFAULT_FFMPEG_TIMEOUT_MS}ms`));
    }, DEFAULT_FFMPEG_TIMEOUT_MS);

    const onAbort = () => {
      clearTimeout(timeout);
      proc.kill("SIGKILL");
      reject(new Error("ffmpeg aborted"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });

    let stderr = "";
    proc.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });

    proc.on("error", (err) => {
      clearTimeout(timeout);
      signal?.removeEventListener("abort", onAbort);
      reject(err);
    });

    proc.on("close", (code) => {
      clearTimeout(timeout);
      signal?.removeEventListener("abort", onAbort);
      if (code === 0) {
        resolve(stderr);
      } else {
        reject(new Error(`ffmpeg exited ${code}: ${stderr.slice(-4000)}`));
      }
    });
  });
}

async function defaultDownload(url: string, dst: string): Promise<void> {
  if (url.startsWith("file://")) {
    await pipeline(createReadStream(url.replace(/^file:\/\//, "")), createWriteStream(dst));
    return;
  }
  const res = await fetch(url);
  if (!res.ok || !res.body) {
    throw new Error(`download failed ${res.status} ${res.statusText} ${url}`);
  }
  await pipeline(Readable.fromWeb(res.body as never), createWriteStream(dst));
}

async function defaultUpload(
  bucket: BucketName,
  key: string,
  src: string,
  contentType: string,
): Promise<void> {
  // Buffer path: prototype clips are small (≤100 MB). If DET grows larger
  // outputs we swap this for a resumable/tus upload.
  const body = await readFile(src);
  const { error } = await supabaseServer()
    .storage.from(bucket)
    .upload(key, body, { upsert: true, contentType });
  if (error) {
    throw new Error(`supabase upload failed: ${error.message}`);
  }
}

async function defaultSign(
  bucket: BucketName,
  key: string,
  ttlSeconds: number,
): Promise<string> {
  const { data, error } = await supabaseServer()
    .storage.from(bucket)
    .createSignedUrl(key, ttlSeconds);
  if (error || !data?.signedUrl) {
    throw new Error(`supabase sign failed: ${error?.message ?? "no url"}`);
  }
  return data.signedUrl;
}

function guessContentType(filename: string): string {
  const ext = filename.toLowerCase().split(".").pop() ?? "";
  switch (ext) {
    case "mp4":
      return "video/mp4";
    case "webm":
      return "video/webm";
    case "mov":
      return "video/quicktime";
    case "mp3":
      return "audio/mpeg";
    case "wav":
      return "audio/wav";
    case "png":
      return "image/png";
    case "jpg":
    case "jpeg":
      return "image/jpeg";
    default:
      return "application/octet-stream";
  }
}

function now(): string {
  return new Date().toISOString();
}

// Re-export bucket constants so DET handlers can route outputs without
// importing from the supabase client directly.
export { BUCKETS };
