import { describe, it, expect } from "vitest";

import { assTime, escapeAssText, packLines, renderASS } from "./ass";
import { CAPTION_STYLES } from "./styles";

describe("assTime", () => {
  it("formats seconds as H:MM:SS.cc", () => {
    expect(assTime(0)).toBe("0:00:00.00");
    expect(assTime(5.25)).toBe("0:00:05.25");
    expect(assTime(61.5)).toBe("0:01:01.50");
    expect(assTime(3661.01)).toBe("1:01:01.01");
  });
  it("clamps negative / NaN to zero", () => {
    expect(assTime(-5)).toBe("0:00:00.00");
    expect(assTime(Number.NaN)).toBe("0:00:00.00");
  });
});

describe("escapeAssText", () => {
  it("escapes braces and backslashes, converts newlines to \\N", () => {
    expect(escapeAssText("hello {world}")).toBe("hello \\{world\\}");
    expect(escapeAssText("a\\b")).toBe("a\\\\b");
    expect(escapeAssText("line1\nline2")).toBe("line1\\Nline2");
  });
});

describe("packLines", () => {
  const words = [
    { word: "hello", start_s: 0, end_s: 0.5 },
    { word: "there", start_s: 0.5, end_s: 1.0 },
    { word: "friend", start_s: 1.0, end_s: 1.5 },
    { word: "how", start_s: 2.5, end_s: 2.8 }, // 1.0s gap — new line
    { word: "are", start_s: 2.8, end_s: 3.0 },
    { word: "you", start_s: 3.0, end_s: 3.3 },
  ];

  it("splits on maxWords", () => {
    const lines = packLines(words, 2, 10); // disable gap-break
    expect(lines).toHaveLength(3);
    expect(lines[0].words.map((w) => w.word)).toEqual(["hello", "there"]);
    expect(lines[0].start_s).toBe(0);
    expect(lines[0].end_s).toBe(1.0);
  });

  it("forces a new line on long gaps", () => {
    const lines = packLines(words, 6, 0.8);
    expect(lines.length).toBeGreaterThanOrEqual(2);
    expect(lines[0].words.at(-1)?.word).toBe("friend");
    expect(lines[1].words[0].word).toBe("how");
  });

  it("skips empty / whitespace words", () => {
    const lines = packLines(
      [
        { word: " ", start_s: 0, end_s: 0.1 },
        { word: "hi", start_s: 0.1, end_s: 0.3 },
      ],
      5,
      5,
    );
    expect(lines).toHaveLength(1);
    expect(lines[0].words.map((w) => w.word)).toEqual(["hi"]);
  });

  it("rejects maxWords < 1", () => {
    expect(() => packLines(words, 0)).toThrow();
  });
});

describe("renderASS", () => {
  const words = [
    { word: "hello", start_s: 0, end_s: 0.5 },
    { word: "world", start_s: 0.5, end_s: 1.0 },
  ];

  it("emits a valid v4.00+ file with style + events", () => {
    const lines = packLines(words, 5, 5);
    const ass = renderASS(lines, {
      style: CAPTION_STYLES.bold_yellow,
      position: "bottom",
    });
    expect(ass).toContain("ScriptType: v4.00+");
    expect(ass).toContain("[V4+ Styles]");
    expect(ass).toContain("Style: Default,Arial,72,");
    expect(ass).toContain("[Events]");
    expect(ass).toMatch(/Dialogue: 0,0:00:00\.00,0:00:01\.00,Default,.*hello world/);
  });

  it("uses alignment 8 for top, 5 for center, 2 for bottom", () => {
    const lines = packLines(words, 5, 5);
    const top = renderASS(lines, { style: CAPTION_STYLES.subtle_white, position: "top" });
    const mid = renderASS(lines, { style: CAPTION_STYLES.subtle_white, position: "center" });
    const bot = renderASS(lines, { style: CAPTION_STYLES.subtle_white, position: "bottom" });
    // Alignment is the 19th field of the Style line (0-indexed 18).
    expect(styleAlignment(top)).toBe(8);
    expect(styleAlignment(mid)).toBe(5);
    expect(styleAlignment(bot)).toBe(2);
  });

  it("karaoke style emits {\\kN} tags per word with word-duration centiseconds", () => {
    const lines = packLines(words, 5, 5);
    const ass = renderASS(lines, {
      style: CAPTION_STYLES.karaoke,
      position: "bottom",
    });
    expect(ass).toContain("{\\k50}hello");
    expect(ass).toContain("{\\k50}world");
  });

  it("non-karaoke styles do not inject \\k tags", () => {
    const lines = packLines(words, 5, 5);
    const ass = renderASS(lines, {
      style: CAPTION_STYLES.tiktok,
      position: "bottom",
    });
    expect(ass).not.toContain("{\\k");
  });
});

function styleAlignment(ass: string): number {
  const line = ass.split("\n").find((l) => l.startsWith("Style: Default,"));
  if (!line) throw new Error("no Style line");
  const fields = line.slice("Style: ".length).split(",");
  return Number(fields[18]);
}
