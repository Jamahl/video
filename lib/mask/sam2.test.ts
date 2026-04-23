import { describe, expect, it } from "vitest";
import { bboxCenter } from "@/lib/mask/sam2";

describe("bboxCenter", () => {
  it("returns the integer center of a bbox", () => {
    expect(bboxCenter({ x1: 0, y1: 0, x2: 100, y2: 200 })).toEqual({ x: 50, y: 100 });
  });
  it("rounds half values", () => {
    expect(bboxCenter({ x1: 10, y1: 10, x2: 11, y2: 12 })).toEqual({ x: 11, y: 11 });
  });
  it("handles fractional coords", () => {
    expect(bboxCenter({ x1: 34.24, y1: 160.08, x2: 597.44, y2: 371.76 })).toEqual({
      x: 316,
      y: 266,
    });
  });
});
