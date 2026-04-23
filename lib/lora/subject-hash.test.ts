import { describe, it, expect } from "vitest";
import { subjectHash } from "./subject-hash";

describe("subjectHash", () => {
  it("is deterministic", () => {
    const a = subjectHash("vid-1", "red jacket");
    const b = subjectHash("vid-1", "red jacket");
    expect(a).toBe(b);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
  });

  it("normalizes case + whitespace", () => {
    const a = subjectHash("vid-1", "red jacket");
    const b = subjectHash("vid-1", "  Red   Jacket ");
    expect(a).toBe(b);
  });

  it("differs across videos", () => {
    const a = subjectHash("vid-1", "red jacket");
    const b = subjectHash("vid-2", "red jacket");
    expect(a).not.toBe(b);
  });

  it("differs across subjects", () => {
    const a = subjectHash("vid-1", "red jacket");
    const b = subjectHash("vid-1", "blue jacket");
    expect(a).not.toBe(b);
  });

  it("is separator-safe", () => {
    // Naive concatenation would collide these: "vid" + "1 red" vs "vid1" + " red".
    const a = subjectHash("vid", "1 red");
    const b = subjectHash("vid1", "red");
    expect(a).not.toBe(b);
  });
});
