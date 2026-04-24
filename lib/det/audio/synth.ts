// Placeholder audio synthesis for DET-8.
//
// The prototype doesn't license real music yet; this module generates
// distinct filler tracks per vibe + SFX via ffmpeg's lavfi source filters
// so every tool run produces recognisably different audio output. Real
// royalty-free library swap happens as a separate operational task —
// callers only need to re-run scripts/seed-audio.ts to replace files.

import type { MusicVibe, SfxName } from "./library";

export const DEFAULT_MUSIC_DURATION_S = 30;
export const DEFAULT_SFX_DURATION_S = 1;

/**
 * Build a filter_complex graph that produces a single mp3-ready audio
 * stream labelled `[out]` for a given music vibe. The caller feeds it to
 * `ffmpeg -f lavfi -filter_complex <graph> -map [out] <out.mp3>`.
 */
export function musicLavfiFilter(vibe: MusicVibe, durationS = DEFAULT_MUSIC_DURATION_S): string {
  const d = durationS.toString();
  switch (vibe) {
    case "upbeat":
      return [
        `sine=frequency=440:duration=${d}[a]`,
        `sine=frequency=880:duration=${d}[b]`,
        `[a][b]amix=inputs=2,tremolo=f=4:d=0.7,volume=0.5[out]`,
      ].join(";");
    case "chill":
      return [
        `sine=frequency=220:duration=${d}[a]`,
        `sine=frequency=330:duration=${d}[b]`,
        `[a][b]amix=inputs=2,lowpass=f=1200,volume=0.4[out]`,
      ].join(";");
    case "cinematic":
      return [
        `sine=frequency=110:duration=${d}[a]`,
        `sine=frequency=165:duration=${d}[b]`,
        `[a][b]amix=inputs=2,aecho=0.6:0.3:1000:0.5,volume=0.5[out]`,
      ].join(";");
    case "hype":
      return [
        `sine=frequency=55:duration=${d}[a]`,
        `sine=frequency=110:duration=${d}[b]`,
        `[a][b]amix=inputs=2,tremolo=f=8:d=0.9,volume=0.55[out]`,
      ].join(";");
    case "corporate":
      return [
        `sine=frequency=261.63:duration=${d}[a]`,
        `sine=frequency=329.63:duration=${d}[b]`,
        `sine=frequency=392.00:duration=${d}[c]`,
        `[a][b][c]amix=inputs=3,lowpass=f=3000,volume=0.4[out]`,
      ].join(";");
    case "trap":
      return [
        `sine=frequency=55:duration=${d}[a]`,
        `anoisesrc=d=${d}:color=pink:amplitude=0.2[b]`,
        `[a][b]amix=inputs=2,tremolo=f=2:d=1,volume=0.5[out]`,
      ].join(";");
    case "lofi":
      return [
        `sine=frequency=220:duration=${d}[a]`,
        `anoisesrc=d=${d}:color=brown:amplitude=0.05[b]`,
        `[a][b]amix=inputs=2,lowpass=f=1000,volume=0.4[out]`,
      ].join(";");
  }
}

export function sfxLavfiFilter(sfx: SfxName): string {
  switch (sfx) {
    case "whoosh":
      return "anoisesrc=d=0.6:color=white:amplitude=0.6,highpass=f=500,lowpass=f=4000,afade=t=in:d=0.1,afade=t=out:st=0.4:d=0.2,volume=0.8[out]";
    case "impact":
      return "anoisesrc=d=0.4:color=brown:amplitude=0.9,lowpass=f=400,afade=t=out:st=0.05:d=0.35,volume=0.9[out]";
    case "sub_bass":
      return "sine=frequency=50:duration=0.8,afade=t=in:d=0.05,afade=t=out:st=0.6:d=0.2,volume=0.9[out]";
    case "riser":
      return "sine=frequency=200:duration=1.0,afade=t=in:d=0.2,afade=t=out:st=0.8:d=0.2,volume=0.6[out]";
    case "click":
      return "sine=frequency=2000:duration=0.05,afade=t=out:st=0.02:d=0.03,volume=0.7[out]";
    case "pop":
      return "sine=frequency=600:duration=0.12,afade=t=in:d=0.01,afade=t=out:st=0.06:d=0.06,volume=0.7[out]";
  }
}
