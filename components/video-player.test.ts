import { describe, expect, it } from "vitest";
import { formatTime } from "./video-player";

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
