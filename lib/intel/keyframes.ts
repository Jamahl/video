import "server-only";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { IntelError } from "@/lib/repo/videos";

// ffmpeg keyframe sampler. Works on a local path OR a signed URL — ffmpeg
// handles HTTP(S) directly. Returns N PNG buffers sampled evenly across the
// clip. The caller picks N (PRD §E.3.2: 4 for 'brief', 8 for 'full').

export type SampledKeyframe = {
  index: number;
  t_s: number;
  png: Buffer;
};

export type SampleKeyframesOptions = {
  n: number;
  max_width?: number; // downscale for vision API — default 768 px
  ffmpeg_bin?: string;
  ffprobe_bin?: string;
};

export async function sampleKeyframes(
  videoPathOrUrl: string,
  opts: SampleKeyframesOptions,
): Promise<SampledKeyframe[]> {
  const n = opts.n;
  if (!Number.isInteger(n) || n < 1 || n > 32) {
    throw new IntelError("ffmpeg_failed", `sampleKeyframes: invalid n=${n}`);
  }
  const maxWidth = opts.max_width ?? 768;
  const ffmpegBin = opts.ffmpeg_bin ?? "ffmpeg";
  const ffprobeBin = opts.ffprobe_bin ?? "ffprobe";

  const duration = await probeDurationSeconds(videoPathOrUrl, ffprobeBin);
  if (!Number.isFinite(duration) || duration <= 0) {
    throw new IntelError("ffmpeg_failed", `could not probe duration: ${duration}`);
  }
  const timestamps = evenlySpacedTimestamps(duration, n);

  const workdir = await mkdtemp(join(tmpdir(), "intel-keyframes-"));
  try {
    const out: SampledKeyframe[] = [];
    for (let i = 0; i < timestamps.length; i++) {
      const t = timestamps[i];
      const outPath = join(workdir, `frame_${String(i).padStart(2, "0")}.png`);
      await runFfmpegSingleFrame(ffmpegBin, videoPathOrUrl, t, outPath, maxWidth);
      out.push({ index: i, t_s: t, png: await readFile(outPath) });
    }
    return out;
  } finally {
    await rm(workdir, { recursive: true, force: true }).catch(() => {});
  }
}

// Exported so tests can assert scheduling without touching ffmpeg.
export function evenlySpacedTimestamps(duration_s: number, n: number): number[] {
  return Array.from({ length: n }, (_, i) => ((i + 0.5) / n) * duration_s);
}

// Sample one frame at a specific timestamp. Used by scene_detect to grab
// per-shot thumbnails at the shot midpoint.
export async function sampleFrameAt(
  videoPathOrUrl: string,
  t_s: number,
  opts: Pick<SampleKeyframesOptions, "max_width" | "ffmpeg_bin"> = {},
): Promise<Buffer> {
  const maxWidth = opts.max_width ?? 768;
  const ffmpegBin = opts.ffmpeg_bin ?? "ffmpeg";
  const workdir = await mkdtemp(join(tmpdir(), "intel-thumb-"));
  try {
    const outPath = join(workdir, "frame.png");
    await runFfmpegSingleFrame(ffmpegBin, videoPathOrUrl, Math.max(0, t_s), outPath, maxWidth);
    return await readFile(outPath);
  } finally {
    await rm(workdir, { recursive: true, force: true }).catch(() => {});
  }
}

export async function probeDurationSeconds(input: string, ffprobeBin = "ffprobe"): Promise<number> {
  const { stdout } = await run(ffprobeBin, [
    "-v",
    "error",
    "-show_entries",
    "format=duration",
    "-of",
    "default=noprint_wrappers=1:nokey=1",
    input,
  ]);
  const d = Number.parseFloat(stdout.trim());
  return d;
}

async function runFfmpegSingleFrame(
  ffmpegBin: string,
  input: string,
  t_s: number,
  outPath: string,
  maxWidth: number,
): Promise<void> {
  // -ss before -i: fast seek (may land on a nearby keyframe)
  // -vframes 1 + image2 writer = one PNG
  // scale w:-2 keeps aspect and forces even height for encoders
  await run(ffmpegBin, [
    "-hide_banner",
    "-loglevel",
    "error",
    "-nostdin",
    "-y",
    "-ss",
    t_s.toFixed(3),
    "-i",
    input,
    "-frames:v",
    "1",
    "-vf",
    `scale='min(${maxWidth},iw)':-2`,
    "-f",
    "image2",
    outPath,
  ]);
}

type RunResult = { stdout: string; stderr: string };

function run(bin: string, args: string[]): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const proc = spawn(bin, args, { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    proc.stdout.on("data", (c) => (stdout += c.toString()));
    proc.stderr.on("data", (c) => (stderr += c.toString()));
    proc.on("error", (err) =>
      reject(new IntelError("ffmpeg_failed", `${bin} spawn failed: ${err.message}`)),
    );
    proc.on("close", (code) => {
      if (code === 0) resolve({ stdout, stderr });
      else
        reject(
          new IntelError(
            "ffmpeg_failed",
            `${bin} exited ${code}: ${stderr.trim().split("\n").slice(-5).join(" | ")}`,
          ),
        );
    });
  });
}
