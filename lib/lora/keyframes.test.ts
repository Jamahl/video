import { describe, it, expect } from "vitest";
import { selectKeyframeTimestamps, packFramesZip } from "./keyframes";

describe("selectKeyframeTimestamps", () => {
  it("spreads N timestamps inside (0, duration)", () => {
    const ts = selectKeyframeTimestamps(10, 4);
    expect(ts).toHaveLength(4);
    expect(ts[0]).toBeGreaterThan(0);
    expect(ts[ts.length - 1]).toBeLessThan(10);
    // Strictly increasing.
    for (let i = 1; i < ts.length; i++) expect(ts[i]).toBeGreaterThan(ts[i - 1]);
  });

  it("returns count=1 as the middle of the clip", () => {
    expect(selectKeyframeTimestamps(10, 1)).toEqual([5]);
  });

  it("rounds to ms precision", () => {
    const ts = selectKeyframeTimestamps(3, 2);
    for (const t of ts) {
      expect(Number(t.toFixed(3))).toBe(t);
    }
  });

  it("rejects non-positive duration", () => {
    expect(() => selectKeyframeTimestamps(0, 4)).toThrow();
    expect(() => selectKeyframeTimestamps(-1, 4)).toThrow();
  });

  it("rejects zero count", () => {
    expect(() => selectKeyframeTimestamps(10, 0)).toThrow();
  });
});

describe("packFramesZip", () => {
  it("produces a zip with one entry per frame", async () => {
    const frames = [
      { name: "frame_0001.jpg", data: Buffer.from("aaaa") },
      { name: "frame_0002.jpg", data: Buffer.from("bbbb") },
    ];
    const buf = await packFramesZip(frames);
    expect(buf.byteLength).toBeGreaterThan(0);
    // zip magic "PK\x03\x04"
    expect(buf.subarray(0, 4).toString("hex")).toBe("504b0304");
    // Both filenames embedded in the central directory section.
    const text = buf.toString("latin1");
    expect(text).toContain("frame_0001.jpg");
    expect(text).toContain("frame_0002.jpg");
  });

  it("rejects empty frames list", async () => {
    await expect(packFramesZip([])).rejects.toThrow();
  });
});
