import "server-only";
import { spawn } from "node:child_process";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { IntelError } from "@/lib/repo/videos";

// Audio extraction primitives used by INTEL-3 transcribe.
//   - hasAudioTrack: ffprobe probe (returns false for silent-track cases too).
//   - extractAudio: ffmpeg → mono 16kHz mp3 in a temp dir. Returned handle
//     owns the directory and exposes .dispose() for cleanup.

export type AudioExtraction = {
  path: string;
  bytes: number;
  container: "mp3" | "webm";
  dispose: () => Promise<void>;
};

export type ExtractAudioOptions = {
  container?: "mp3" | "webm";
  sample_rate_hz?: number;
  bitrate_kbps?: number;
  ffmpeg_bin?: string;
};

export async function hasAudioTrack(
  videoPathOrUrl: string,
  ffprobeBin = "ffprobe",
): Promise<boolean> {
  try {
    const { stdout } = await run(ffprobeBin, [
      "-v",
      "error",
      "-select_streams",
      "a:0",
      "-show_entries",
      "stream=codec_type",
      "-of",
      "default=noprint_wrappers=1:nokey=1",
      videoPathOrUrl,
    ]);
    return stdout.trim() === "audio";
  } catch (err) {
    // ffprobe failures are not "no audio" — surface them so the handler
    // doesn't silently mis-report.
    throw new IntelError(
      "codec_unsupported",
      `ffprobe failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

export async function extractAudio(
  videoPathOrUrl: string,
  opts: ExtractAudioOptions = {},
): Promise<AudioExtraction> {
  const container = opts.container ?? "mp3";
  const sampleRate = opts.sample_rate_hz ?? 16000;
  const bitrate = opts.bitrate_kbps ?? 64;
  const ffmpegBin = opts.ffmpeg_bin ?? "ffmpeg";

  const workdir = await mkdtemp(join(tmpdir(), "intel-audio-"));
  const outPath = join(workdir, `audio.${container}`);
  const codecArgs =
    container === "mp3"
      ? ["-c:a", "libmp3lame", "-b:a", `${bitrate}k`]
      : ["-c:a", "libopus", "-b:a", `${bitrate}k`];
  try {
    await run(ffmpegBin, [
      "-hide_banner",
      "-loglevel",
      "error",
      "-nostdin",
      "-y",
      "-i",
      videoPathOrUrl,
      "-vn",
      "-sn",
      "-ac",
      "1",
      "-ar",
      String(sampleRate),
      ...codecArgs,
      "-f",
      container,
      outPath,
    ]);
    const { size } = await stat(outPath);
    return {
      path: outPath,
      bytes: size,
      container,
      dispose: async () => {
        await rm(workdir, { recursive: true, force: true }).catch(() => {});
      },
    };
  } catch (err) {
    await rm(workdir, { recursive: true, force: true }).catch(() => {});
    if (err instanceof IntelError) throw err;
    throw new IntelError(
      "ffmpeg_failed",
      `audio extract failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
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
