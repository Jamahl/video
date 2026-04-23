import "server-only";
import { spawn } from "node:child_process";
import { IntelError } from "@/lib/repo/videos";

// ffmpeg-based scene detection. The `select='gt(scene,<threshold>)'` filter
// keeps only frames whose scene-change score exceeds the threshold; pair it
// with `metadata=print` to emit `pts_time` + `lavfi.scene_score` lines to
// stderr, which we parse into cut points. 0.3 is the default PRD threshold
// — empirically tight enough to split distinct shots without firing on
// per-frame brightness shifts in animated sources.

export const DEFAULT_SCENE_THRESHOLD = 0.3;

export type SceneCut = {
  t_s: number;
  score: number;
};

export type Shot = {
  index: number;
  start_s: number;
  end_s: number;
};

export type DetectShotsOptions = {
  threshold?: number;
  ffmpegBin?: string;
  ffprobeBin?: string;
  /** Ignore cuts whose start is within this many seconds of each other. */
  min_shot_length_s?: number;
};

export async function detectShots(
  videoPathOrUrl: string,
  opts: DetectShotsOptions = {},
): Promise<Shot[]> {
  const threshold = opts.threshold ?? DEFAULT_SCENE_THRESHOLD;
  const ffmpegBin = opts.ffmpegBin ?? "ffmpeg";
  const ffprobeBin = opts.ffprobeBin ?? "ffprobe";
  const minShotLen = opts.min_shot_length_s ?? 0.25;

  const duration = await probeDurationSeconds(videoPathOrUrl, ffprobeBin);
  if (!Number.isFinite(duration) || duration <= 0) {
    throw new IntelError("ffmpeg_failed", `could not probe duration: ${duration}`);
  }
  const cuts = await runSceneDetect(videoPathOrUrl, threshold, ffmpegBin);
  return cutsToShots(cuts, duration, minShotLen);
}

export function cutsToShots(
  cuts: SceneCut[],
  duration_s: number,
  min_shot_length_s: number,
): Shot[] {
  const times = cuts
    .map((c) => c.t_s)
    .filter((t) => t > 0 && t < duration_s)
    .sort((a, b) => a - b);

  const boundaries: number[] = [0];
  for (const t of times) {
    const prev = boundaries[boundaries.length - 1];
    if (t - prev >= min_shot_length_s) boundaries.push(t);
  }
  if (duration_s - boundaries[boundaries.length - 1] < min_shot_length_s) {
    // Drop a trailing cut that would produce a sub-minimum tail shot.
    if (boundaries.length > 1) boundaries.pop();
  }
  boundaries.push(duration_s);

  const shots: Shot[] = [];
  for (let i = 0; i < boundaries.length - 1; i++) {
    shots.push({ index: i, start_s: boundaries[i], end_s: boundaries[i + 1] });
  }
  return shots;
}

async function probeDurationSeconds(input: string, ffprobeBin: string): Promise<number> {
  const { stdout } = await run(ffprobeBin, [
    "-v",
    "error",
    "-show_entries",
    "format=duration",
    "-of",
    "default=noprint_wrappers=1:nokey=1",
    input,
  ]);
  return Number.parseFloat(stdout.trim());
}

async function runSceneDetect(
  input: string,
  threshold: number,
  ffmpegBin: string,
): Promise<SceneCut[]> {
  // Output the metadata on stderr via `metadata=print`. We don't need any
  // video output, so the sink is `-f null -`.
  const { stderr } = await run(ffmpegBin, [
    "-hide_banner",
    "-loglevel",
    "info",
    "-nostdin",
    "-i",
    input,
    "-vf",
    `select='gt(scene,${threshold})',metadata=print`,
    "-an",
    "-sn",
    "-f",
    "null",
    "-",
  ]);
  return parseSceneMetadata(stderr);
}

const FRAME_LINE = /frame:\s*\d+\s+pts:\s*\d+\s+pts_time:\s*([\d.]+)/;
const SCORE_LINE = /lavfi\.scene_score\s*=\s*([\d.]+)/;

export function parseSceneMetadata(stderr: string): SceneCut[] {
  const cuts: SceneCut[] = [];
  let pendingTime: number | null = null;
  for (const line of stderr.split("\n")) {
    const frame = FRAME_LINE.exec(line);
    if (frame) {
      pendingTime = Number.parseFloat(frame[1]);
      continue;
    }
    const score = SCORE_LINE.exec(line);
    if (score && pendingTime !== null) {
      cuts.push({ t_s: pendingTime, score: Number.parseFloat(score[1]) });
      pendingTime = null;
    }
  }
  return cuts;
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
