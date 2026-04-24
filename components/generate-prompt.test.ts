import { describe, expect, it } from "vitest";
import { buildGeneratePrompt } from "./generate-prompt";

describe("buildGeneratePrompt", () => {
  it("produces a compact, model-readable instruction", () => {
    expect(
      buildGeneratePrompt({
        prompt: "a woman in a red jacket walking a Tokyo street at night",
        aspect: "9:16",
        duration: 8,
        tier: "wan-2.2",
      }),
    ).toBe(
      "Generate a 8s 9:16 clip with wan-2.2: a woman in a red jacket walking a Tokyo street at night",
    );
  });

  it("clamps duration into the generate_video input range (1..12)", () => {
    expect(
      buildGeneratePrompt({
        prompt: "x",
        aspect: "1:1",
        duration: 99,
        tier: "veo-3",
      }),
    ).toContain("12s");
    expect(
      buildGeneratePrompt({
        prompt: "x",
        aspect: "1:1",
        duration: 0,
        tier: "veo-3",
      }),
    ).toContain("1s");
  });

  it("trims the prompt", () => {
    expect(
      buildGeneratePrompt({
        prompt: "   hello   ",
        aspect: "16:9",
        duration: 4,
        tier: "kling-2.1",
      }),
    ).toMatch(/hello$/);
  });
});
