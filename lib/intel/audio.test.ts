import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { extractAudio, hasAudioTrack } from "./audio";

const hasFfmpeg = (() => {
  const a = spawnSync("ffmpeg", ["-version"]);
  const b = spawnSync("ffprobe", ["-version"]);
  return a.status === 0 && b.status === 0;
})();

describe.skipIf(!hasFfmpeg)("audio extraction (ffmpeg)", () => {
  let workdir: string;
  let silentClip: string;
  let audioClip: string;

  beforeAll(() => {
    workdir = mkdtempSync(join(tmpdir(), "intel-audio-test-"));
    silentClip = join(workdir, "silent.mp4");
    audioClip = join(workdir, "withaudio.mp4");

    // Video-only clip (no audio stream at all).
    const vid = spawnSync(
      "ffmpeg",
      [
        "-hide_banner",
        "-loglevel",
        "error",
        "-y",
        "-f",
        "lavfi",
        "-i",
        "testsrc2=size=160x90:rate=15:duration=2",
        "-c:v",
        "libx264",
        "-pix_fmt",
        "yuv420p",
        silentClip,
      ],
      { stdio: "inherit" },
    );
    if (vid.status !== 0 || !existsSync(silentClip)) {
      throw new Error("failed to make silent clip");
    }

    // Video + sine-wave audio track.
    const both = spawnSync(
      "ffmpeg",
      [
        "-hide_banner",
        "-loglevel",
        "error",
        "-y",
        "-f",
        "lavfi",
        "-i",
        "testsrc2=size=160x90:rate=15:duration=2",
        "-f",
        "lavfi",
        "-i",
        "sine=frequency=440:sample_rate=16000:duration=2",
        "-c:v",
        "libx264",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        "-b:a",
        "64k",
        "-shortest",
        audioClip,
      ],
      { stdio: "inherit" },
    );
    if (both.status !== 0 || !existsSync(audioClip)) {
      throw new Error("failed to make audio clip");
    }
  });

  afterAll(() => rmSync(workdir, { recursive: true, force: true }));

  it("hasAudioTrack returns false for video-only clips", async () => {
    await expect(hasAudioTrack(silentClip)).resolves.toBe(false);
  });

  it("hasAudioTrack returns true for clips with an audio stream", async () => {
    await expect(hasAudioTrack(audioClip)).resolves.toBe(true);
  });

  it("extractAudio produces a non-empty mp3 and cleans up after dispose", async () => {
    const extraction = await extractAudio(audioClip, { container: "mp3" });
    expect(extraction.container).toBe("mp3");
    expect(extraction.bytes).toBeGreaterThan(500);
    expect(existsSync(extraction.path)).toBe(true);
    await extraction.dispose();
    expect(existsSync(extraction.path)).toBe(false);
  }, 20_000);
});
