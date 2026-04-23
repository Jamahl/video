import { spawn } from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

// LORA-1 keyframe extraction + packaging.
//
// Two pure pieces (timestamp selection + zip packing) are the unit of test
// because they run in CI deterministically. The ffmpeg invocation and video
// download touch disk/network and are only exercised under RUN_LIVE=1 via the
// Trigger.dev task. DET-1 is the eventual owner of the shared ffmpeg worker;
// we use @ffmpeg-installer/ffmpeg directly here so LORA-1 does not block on it.

/**
 * Pick N timestamps evenly spaced inside (0, duration), excluding the endpoints.
 * ostris trainer works well with 15-25 images showing the subject from varied
 * angles/poses, so we spread samples across the whole clip.
 */
export function selectKeyframeTimestamps(durationS: number, count: number): number[] {
  if (!Number.isFinite(durationS) || durationS <= 0) {
    throw new Error(`invalid duration: ${durationS}`);
  }
  if (!Number.isFinite(count) || count < 1) {
    throw new Error(`invalid count: ${count}`);
  }
  const step = durationS / (count + 1);
  return Array.from({ length: count }, (_, i) => +(step * (i + 1)).toFixed(3));
}

/** Frame payload ready to go into the training zip. */
export type Keyframe = {
  name: string; // e.g. "frame_0001.jpg"
  data: Buffer;
};

/**
 * Pack keyframes into a flat zip. ostris trainer expects `image.{jpg,png}`
 * optionally paired with `image.txt` captions; we skip captions in the prototype.
 * Uses jszip to stay pure JS — no native deps.
 */
export async function packFramesZip(frames: Keyframe[]): Promise<Buffer> {
  if (frames.length === 0) throw new Error("packFramesZip: no frames");
  const { default: JSZip } = await import("jszip");
  const zip = new JSZip();
  for (const f of frames) zip.file(f.name, f.data);
  return zip.generateAsync({ type: "nodebuffer", compression: "STORE" }) as Promise<Buffer>;
}

/**
 * Extract frames at the given timestamps from a remote video URL.
 * Streams the video to a temp file, runs ffmpeg per timestamp to decode a
 * single JPEG, then cleans up. Executes locally wherever Node can spawn
 * processes (dev, Trigger.dev task). Never called from an API route — routes
 * must dispatch via Trigger.dev per the long-job contract.
 */
export async function extractKeyframesFromUrl(
  videoUrl: string,
  timestamps: number[],
): Promise<Keyframe[]> {
  const workDir = join(tmpdir(), `lora-kf-${randomUUID()}`);
  await mkdir(workDir, { recursive: true });
  try {
    const videoPath = join(workDir, "source.mp4");
    await downloadToFile(videoUrl, videoPath);
    const { default: ffmpegStaticPath } = await import("ffmpeg-static");
    if (!ffmpegStaticPath) throw new Error("ffmpeg-static binary path unresolved");
    const ffmpegPath = ffmpegStaticPath;

    const frames: Keyframe[] = [];
    for (let i = 0; i < timestamps.length; i++) {
      const t = timestamps[i];
      const name = `frame_${String(i + 1).padStart(4, "0")}.jpg`;
      const outPath = join(workDir, name);
      await runFfmpegExtract(ffmpegPath, videoPath, t, outPath);
      frames.push({ name, data: await readFile(outPath) });
    }
    return frames;
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}

async function downloadToFile(url: string, dest: string): Promise<void> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`download failed: ${res.status} ${url}`);
  const buf = Buffer.from(await res.arrayBuffer());
  await writeFile(dest, buf);
}

function runFfmpegExtract(
  ffmpegPath: string,
  videoPath: string,
  atSeconds: number,
  outPath: string,
): Promise<void> {
  return new Promise((resolve, reject) => {
    // -ss before -i seeks on the input (fast, keyframe-accurate enough for training).
    // -frames:v 1 extracts a single frame; -q:v 2 keeps JPEG quality high.
    const args = [
      "-y",
      "-ss",
      String(atSeconds),
      "-i",
      videoPath,
      "-frames:v",
      "1",
      "-q:v",
      "2",
      outPath,
    ];
    const child = spawn(ffmpegPath, args, { stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`ffmpeg exit ${code}: ${stderr.slice(-500)}`));
    });
  });
}
