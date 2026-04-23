// DET-1 live integration test.
// Gated by RUN_LIVE=1. Round-trips a real clip through supabase storage:
//   1. generate a 6 s testsrc clip locally with ffmpeg-static
//   2. upload it to the `videos` bucket
//   3. mint a signed URL
//   4. feed it to runFfmpeg with `-t 3 -c copy`
//   5. assert the returned signed URL streams a non-empty MP4 back
//
// This is the DET-1 End condition from TASKS.md.

import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { describe, it, expect, beforeAll } from "vitest";

import ffmpegStaticPath from "ffmpeg-static";

import { runFfmpeg } from "./ffmpeg";
import { supabaseServer, BUCKETS, SIGNED_URL_TTL_SECONDS } from "@/lib/clients/supabase";

const runLive = process.env.RUN_LIVE === "1";
const describeLive = runLive ? describe : describe.skip;

async function genTestClip(dst: string, durationS: number): Promise<void> {
  const bin = ffmpegStaticPath;
  if (!bin) throw new Error("ffmpeg-static missing");
  await new Promise<void>((resolve, reject) => {
    const proc = spawn(
      bin,
      [
        "-y",
        "-f",
        "lavfi",
        "-i",
        `testsrc=duration=${durationS}:size=320x240:rate=10`,
        "-pix_fmt",
        "yuv420p",
        dst,
      ],
      { stdio: ["ignore", "ignore", "pipe"] as const },
    );
    proc.on("error", reject);
    proc.on("close", (code: number | null) =>
      code === 0 ? resolve() : reject(new Error(`testsrc exited ${code}`)),
    );
  });
}

describeLive("runFfmpeg (live, RUN_LIVE=1)", () => {
  let sourceSignedUrl = "";
  let sourceKey = "";

  beforeAll(async () => {
    const dir = await mkdtemp(join(tmpdir(), "det-live-"));
    const src = join(dir, "src.mp4");
    await genTestClip(src, 6);

    sourceKey = `__det-test/${randomUUID()}/src.mp4`;
    const buf = await readFile(src);
    const supa = supabaseServer();
    const up = await supa.storage
      .from(BUCKETS.videos)
      .upload(sourceKey, buf, { upsert: true, contentType: "video/mp4" });
    if (up.error) throw up.error;

    const signed = await supa.storage
      .from(BUCKETS.videos)
      .createSignedUrl(sourceKey, SIGNED_URL_TTL_SECONDS.playback);
    if (signed.error || !signed.data?.signedUrl) {
      throw signed.error ?? new Error("no signed url");
    }
    sourceSignedUrl = signed.data.signedUrl;

    await rm(dir, { recursive: true, force: true });
  }, 60_000);

  it("trims 6s clip to 3s and returns a streamable signed URL", async () => {
    const outKey = `__det-test/${randomUUID()}/trim.mp4`;
    const result = await runFfmpeg(
      ["-y", "-i", "in.mp4", "-t", "3", "-c", "copy", "out.mp4"],
      [{ url: sourceSignedUrl, name: "in.mp4" }],
      [{ name: "out.mp4", bucket: BUCKETS.videos, storage_key: outKey }],
      { tool_name: "trim" },
    );

    expect(result.outputs).toHaveLength(1);
    const out = result.outputs[0];
    expect(out.size_bytes).toBeGreaterThan(0);
    expect(out.signed_url).toMatch(/^https?:\/\//);

    const downloaded = await fetch(out.signed_url);
    expect(downloaded.ok).toBe(true);
    const body = await downloaded.arrayBuffer();
    expect(body.byteLength).toBe(out.size_bytes);

    // Tidy. Failures here shouldn't fail the test.
    const supa = supabaseServer();
    await supa.storage.from(BUCKETS.videos).remove([sourceKey, outKey]).catch(() => undefined);
  }, 120_000);
});
