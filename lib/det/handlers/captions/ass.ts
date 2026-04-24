// ASS subtitle file builder.
// Packs INTEL-3 Whisper words into lines of up to N words each, renders a
// full ASS v4.00+ file the `subtitles` ffmpeg filter can burn in.

import type { TranscribeWord } from "@/lib/tools/transcribe";
import {
  alignmentFor,
  type CaptionPosition,
  type CaptionStyle,
} from "./styles";

export type CaptionLine = {
  start_s: number;
  end_s: number;
  words: TranscribeWord[];
};

/**
 * Group adjacent words into lines of at most `maxWords`. Consecutive words
 * with a gap >= gapBreakS force a new line so the caption doesn't sit idle
 * during a long pause.
 */
export function packLines(
  words: TranscribeWord[],
  maxWords: number,
  gapBreakS = 1.2,
): CaptionLine[] {
  if (maxWords < 1) throw new Error(`packLines: maxWords must be >= 1 (got ${maxWords})`);
  const lines: CaptionLine[] = [];
  let current: TranscribeWord[] = [];
  let prevEnd: number | null = null;
  for (const w of words) {
    if (!w.word?.trim()) continue;
    const longGap = prevEnd !== null && w.start_s - prevEnd >= gapBreakS;
    if ((current.length >= maxWords || longGap) && current.length > 0) {
      lines.push(toLine(current));
      current = [];
    }
    current.push(w);
    prevEnd = w.end_s;
  }
  if (current.length > 0) lines.push(toLine(current));
  return lines;
}

function toLine(words: TranscribeWord[]): CaptionLine {
  return {
    start_s: words[0].start_s,
    end_s: words[words.length - 1].end_s,
    words: [...words],
  };
}

export type RenderAssOptions = {
  style: CaptionStyle;
  position: CaptionPosition;
  playResX?: number;
  playResY?: number;
};

/** Build a full ASS v4.00+ file that burns in `lines` using `style`. */
export function renderASS(lines: CaptionLine[], opts: RenderAssOptions): string {
  const playX = opts.playResX ?? 1920;
  const playY = opts.playResY ?? 1080;
  const alignment = alignmentFor(opts.position);

  const header = [
    "[Script Info]",
    "ScriptType: v4.00+",
    "WrapStyle: 2",
    "ScaledBorderAndShadow: yes",
    `PlayResX: ${playX}`,
    `PlayResY: ${playY}`,
    "YCbCr Matrix: TV.709",
    "",
    "[V4+ Styles]",
    "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    [
      "Style: Default",
      opts.style.fontname,
      String(opts.style.fontsize),
      opts.style.primaryColour,
      opts.style.secondaryColour,
      opts.style.outlineColour,
      opts.style.backColour,
      String(opts.style.bold),
      "0", // italic
      "0", // underline
      "0", // strikeout
      "100", // scaleX
      "100", // scaleY
      "0", // spacing
      "0", // angle
      "1", // border style 1 = outline+shadow
      String(opts.style.outline),
      String(opts.style.shadow),
      String(alignment),
      "40", // marginL
      "40", // marginR
      String(opts.style.marginV),
      "1", // encoding
    ].join(","),
    "",
    "[Events]",
    "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
  ];

  const events = lines.map((line) => {
    const text = opts.style.karaoke ? karaokeText(line) : plainText(line);
    return [
      "Dialogue: 0",
      assTime(line.start_s),
      assTime(line.end_s),
      "Default",
      "", // name
      "0", // marginL
      "0", // marginR
      "0", // marginV
      "", // effect
      text,
    ].join(",");
  });

  return [...header, ...events, ""].join("\n");
}

/** Convert seconds → ASS `H:MM:SS.cc` (centisecond). */
export function assTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) seconds = 0;
  const totalCs = Math.round(seconds * 100);
  const cs = totalCs % 100;
  const totalS = Math.floor(totalCs / 100);
  const s = totalS % 60;
  const totalM = Math.floor(totalS / 60);
  const m = totalM % 60;
  const h = Math.floor(totalM / 60);
  return `${h}:${pad2(m)}:${pad2(s)}.${pad2(cs)}`;
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

function plainText(line: CaptionLine): string {
  return line.words.map((w) => escapeAssText(w.word.trim())).join(" ");
}

/**
 * Karaoke: `{\kDURATION_CS}` precedes each word. DURATION_CS is the word's
 * own duration (end - start) in centiseconds — libass uses the cumulative
 * sum to pace the highlight transition.
 */
function karaokeText(line: CaptionLine): string {
  const parts: string[] = [];
  for (let i = 0; i < line.words.length; i++) {
    const w = line.words[i];
    const durCs = Math.max(1, Math.round((w.end_s - w.start_s) * 100));
    const sep = i === 0 ? "" : " ";
    parts.push(`${sep}{\\k${durCs}}${escapeAssText(w.word.trim())}`);
  }
  return parts.join("");
}

/**
 * Escape text for an ASS Dialogue line. `\N` is the literal newline; braces
 * would be parsed as override blocks so we wrap them. Leading spaces
 * survive because the Dialogue fields are comma-separated, not trimmed.
 */
export function escapeAssText(s: string): string {
  return s
    .replace(/\\/g, "\\\\")
    .replace(/{/g, "\\{")
    .replace(/}/g, "\\}")
    .replace(/\r?\n/g, "\\N");
}
