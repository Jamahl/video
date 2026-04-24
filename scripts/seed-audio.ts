// DET-8 seed script: generate placeholder vibe tracks + SFX via the
// bundled ffmpeg-static binary and upload to the Supabase `audio/` bucket.
// Idempotent — re-running replaces existing objects in place (upsert).
//
// Run with:
//   pnpm tsx scripts/seed-audio.ts
// Add --dry-run to synthesise locally without uploading.

import "server-only";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";

import ffmpegStaticPath from "ffmpeg-static";

import { BUCKETS, supabaseServer } from "@/lib/clients/supabase";
import {
  MUSIC_VIBES,
  SFX_NAMES,
  musicObjectPath,
  sfxObjectPath,
} from "@/lib/det/audio/library";
import { musicLavfiFilter, sfxLavfiFilter } from "@/lib/det/audio/synth";

type SeedOpts = { dryRun?: boolean };

async function seed(opts: SeedOpts = {}): Promise<void> {
  const bin = ffmpegStaticPath;
  if (!bin) throw new Error("ffmpeg-static missing");

  const workdir = await mkdtemp(join(tmpdir(), "det-seed-audio-"));
  const supa = opts.dryRun ? null : supabaseServer();

  try {
    for (const vibe of MUSIC_VIBES) {
      const out = join(workdir, `${vibe}.mp3`);
      console.log(`[music] synth ${vibe}`);
      await runFfmpeg(bin, [
        "-y",
        "-filter_complex",
        musicLavfiFilter(vibe),
        "-map",
        "[out]",
        "-b:a",
        "192k",
        "-ar",
        "44100",
        out,
      ]);
      if (supa) {
        const bytes = await readFile(out);
        const path = musicObjectPath(vibe);
        const { error } = await supa.storage
          .from(BUCKETS.audio)
          .upload(path, bytes, { upsert: true, contentType: "audio/mpeg" });
        if (error) throw new Error(`upload ${path} failed: ${error.message}`);
        console.log(`[music] uploaded ${BUCKETS.audio}/${path} (${bytes.byteLength} B)`);
      }
    }

    for (const sfx of SFX_NAMES) {
      const out = join(workdir, `${sfx}.mp3`);
      console.log(`[sfx] synth ${sfx}`);
      await runFfmpeg(bin, [
        "-y",
        "-filter_complex",
        sfxLavfiFilter(sfx),
        "-map",
        "[out]",
        "-b:a",
        "192k",
        "-ar",
        "44100",
        out,
      ]);
      if (supa) {
        const bytes = await readFile(out);
        const path = sfxObjectPath(sfx);
        const { error } = await supa.storage
          .from(BUCKETS.audio)
          .upload(path, bytes, { upsert: true, contentType: "audio/mpeg" });
        if (error) throw new Error(`upload ${path} failed: ${error.message}`);
        console.log(`[sfx] uploaded ${BUCKETS.audio}/${path} (${bytes.byteLength} B)`);
      }
    }
  } finally {
    await rm(workdir, { recursive: true, force: true });
  }
  console.log("done");
}

function runFfmpeg(bin: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const proc = spawn(bin, args, { stdio: ["ignore", "ignore", "pipe"] as const });
    let stderr = "";
    proc.stderr.on("data", (c: Buffer) => (stderr += c.toString()));
    proc.on("error", reject);
    proc.on("close", (code: number | null) =>
      code === 0
        ? resolve()
        : reject(new Error(`ffmpeg exited ${code}: ${stderr.slice(-2000)}`)),
    );
  });
}

const isDryRun = process.argv.includes("--dry-run");
seed({ dryRun: isDryRun }).catch((err) => {
  console.error(err);
  process.exit(1);
});
