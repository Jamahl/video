import { describe, expect, it } from "vitest";
import { bboxArea, normalizeUrls, parseFlorence2Text } from "@/lib/mask/parse";

describe("parseFlorence2Text", () => {
  it("parses CAPTION_TO_PHRASE_GROUNDING output", () => {
    const text =
      "{'<CAPTION_TO_PHRASE_GROUNDING>': {'bboxes': [[34.24, 160.08, 597.44, 371.76]], 'labels': ['red jacket']}}";
    const parsed = parseFlorence2Text(text);
    expect(parsed.bboxes).toEqual([
      { x1: 34.24, y1: 160.08, x2: 597.44, y2: 371.76 },
    ]);
    expect(parsed.labels).toEqual(["red jacket"]);
  });

  it("parses multi-bbox OD output", () => {
    const text =
      "{'<OD>': {'bboxes': [[34.24, 160.08, 597.44, 371.76], [456.0, 97.68, 580.16, 261.84]], 'labels': ['car', 'door']}}";
    const parsed = parseFlorence2Text(text);
    expect(parsed.bboxes).toHaveLength(2);
    expect(parsed.bboxes[1]).toEqual({
      x1: 456,
      y1: 97.68,
      x2: 580.16,
      y2: 261.84,
    });
    expect(parsed.labels).toEqual(["car", "door"]);
  });

  it("returns empty arrays when no bboxes", () => {
    const text = "{'<CAPTION_TO_PHRASE_GROUNDING>': {'bboxes': [], 'labels': []}}";
    const parsed = parseFlorence2Text(text);
    expect(parsed.bboxes).toEqual([]);
    expect(parsed.labels).toEqual([]);
  });

  it("returns empty arrays when the response is malformed", () => {
    const parsed = parseFlorence2Text("no bboxes here");
    expect(parsed.bboxes).toEqual([]);
    expect(parsed.labels).toEqual([]);
  });

  it("pads labels when Florence-2 returns fewer labels than bboxes", () => {
    const text =
      "{'<CAPTION_TO_PHRASE_GROUNDING>': {'bboxes': [[1,2,3,4],[5,6,7,8]], 'labels': ['only']}}";
    const parsed = parseFlorence2Text(text);
    expect(parsed.bboxes).toHaveLength(2);
    expect(parsed.labels).toEqual(["only", ""]);
  });
});

describe("bboxArea", () => {
  it("computes pixel area", () => {
    expect(bboxArea({ x1: 10, y1: 10, x2: 30, y2: 40 })).toBe(600);
  });
  it("clamps to 0 for inverted bboxes", () => {
    expect(bboxArea({ x1: 50, y1: 50, x2: 10, y2: 10 })).toBe(0);
  });
});

describe("normalizeUrls", () => {
  it("handles a plain string", () => {
    expect(normalizeUrls("https://x/y.png")).toEqual(["https://x/y.png"]);
  });

  it("handles a string array", () => {
    expect(normalizeUrls(["a", "b"])).toEqual(["a", "b"]);
  });

  it("handles an array of FileOutput-shaped objects (url() method)", () => {
    const fake = {
      url: () => new URL("https://x/frame-0.png"),
    };
    expect(normalizeUrls([fake])).toEqual(["https://x/frame-0.png"]);
  });

  it("handles an array of objects with a url string", () => {
    expect(normalizeUrls([{ url: "https://x/frame-0.png" }])).toEqual([
      "https://x/frame-0.png",
    ]);
  });

  it("returns [] for nullish", () => {
    expect(normalizeUrls(null)).toEqual([]);
    expect(normalizeUrls(undefined)).toEqual([]);
  });
});
