import { describe, it, expect } from "vitest";
import {
  describeVideoRequestHash,
  VISION_DESCRIBER_PROMPT_VERSION,
} from "./request-hash";

describe("describeVideoRequestHash", () => {
  const base = {
    video_id: "vid-abc",
    storage_key: "videos/abc.mp4",
    detail: "brief" as const,
    n_keyframes: 4,
  };

  it("is deterministic for the same input", () => {
    const a = describeVideoRequestHash(base);
    const b = describeVideoRequestHash({ ...base });
    expect(a).toBe(b);
  });

  it("differs when detail changes", () => {
    const a = describeVideoRequestHash(base);
    const b = describeVideoRequestHash({ ...base, detail: "full", n_keyframes: 8 });
    expect(a).not.toBe(b);
  });

  it("differs when storage_key changes", () => {
    const a = describeVideoRequestHash(base);
    const b = describeVideoRequestHash({ ...base, storage_key: "videos/xyz.mp4" });
    expect(a).not.toBe(b);
  });

  it("tolerates null storage_key", () => {
    expect(() => describeVideoRequestHash({ ...base, storage_key: null })).not.toThrow();
  });

  it("produces a 32-char hex fingerprint", () => {
    expect(describeVideoRequestHash(base)).toMatch(/^[0-9a-f]{32}$/);
  });

  it("has a versioned prompt tag", () => {
    expect(VISION_DESCRIBER_PROMPT_VERSION).toBe("v1");
  });
});
