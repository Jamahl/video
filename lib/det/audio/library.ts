// Canonical keys for the DET-8 royalty-free audio library stored in the
// Supabase `audio/` bucket. One track per vibe, one clip per sfx name.
//
// The `storage_key` form matches lib/storage.ts and lib/repo/videos.ts:
// "<bucket>/<path>". add_music / add_sfx handlers sign these via
// signStorageKey() and feed the result to ffmpeg.

import { BUCKETS } from "@/lib/clients/supabase";

export const MUSIC_VIBES = [
  "upbeat",
  "chill",
  "cinematic",
  "hype",
  "corporate",
  "trap",
  "lofi",
] as const;
export type MusicVibe = (typeof MUSIC_VIBES)[number];

export const SFX_NAMES = [
  "whoosh",
  "impact",
  "sub_bass",
  "riser",
  "click",
  "pop",
] as const;
export type SfxName = (typeof SFX_NAMES)[number];

/** Object path within the `audio` bucket. */
export function musicObjectPath(vibe: MusicVibe): string {
  return `music/${vibe}.mp3`;
}

/** Object path within the `audio` bucket. */
export function sfxObjectPath(sfx: SfxName): string {
  return `sfx/${sfx}.mp3`;
}

/** DB-style `storage_key` ("audio/...") — handed to signStorageKey(). */
export function musicStorageKey(vibe: MusicVibe): string {
  return `${BUCKETS.audio}/${musicObjectPath(vibe)}`;
}

export function sfxStorageKey(sfx: SfxName): string {
  return `${BUCKETS.audio}/${sfxObjectPath(sfx)}`;
}
