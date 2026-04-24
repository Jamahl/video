import { describe, expect, it } from "vitest";
import { computeClickPct, formatTime } from "./video-player";

describe("formatTime", () => {
  it("zero", () => {
    expect(formatTime(0)).toBe("0:00");
  });
  it("seconds < 60", () => {
    expect(formatTime(7)).toBe("0:07");
    expect(formatTime(59.9)).toBe("0:59");
  });
  it("minutes", () => {
    expect(formatTime(60)).toBe("1:00");
    expect(formatTime(125)).toBe("2:05");
    expect(formatTime(600)).toBe("10:00");
  });
  it("rejects non-finite or negative", () => {
    expect(formatTime(Number.NaN)).toBe("0:00");
    expect(formatTime(-1)).toBe("0:00");
    expect(formatTime(Number.POSITIVE_INFINITY)).toBe("0:00");
  });
});

describe("computeClickPct", () => {
  const rect = { left: 100, top: 50, width: 200, height: 100 };
  it("center", () => {
    expect(computeClickPct({ clientX: 200, clientY: 100 }, rect)).toEqual({
      x_pct: 50,
      y_pct: 50,
    });
  });
  it("clamps negatives to 0", () => {
    expect(computeClickPct({ clientX: 0, clientY: 0 }, rect).x_pct).toBe(0);
    expect(computeClickPct({ clientX: 0, clientY: 0 }, rect).y_pct).toBe(0);
  });
  it("clamps overflow to 100", () => {
    expect(computeClickPct({ clientX: 999, clientY: 999 }, rect)).toEqual({
      x_pct: 100,
      y_pct: 100,
    });
  });
});
