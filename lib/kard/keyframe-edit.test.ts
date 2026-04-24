import { describe, expect, it, vi } from "vitest";

import {
  anchorVerifierPrompt,
  editKeyframe,
  KeyframeEditError,
  KEYFRAME_EDIT_MAX_ATTEMPTS,
  KEYFRAME_EDIT_PASS_THRESHOLD,
  parseAnchorVerdict,
  type AnchorVerdict,
  type EditKeyframeDeps,
  type EditKeyframeInput,
} from "./keyframe-edit";
import { KARD_REPLICATE_MODELS } from "./versions";

const BASE_INPUT: EditKeyframeInput = {
  anchorImageUrl: "https://cdn/anchor.png",
  maskImageUrl: "https://cdn/mask.png",
  instruction: "make the jacket green, keep the fabric",
};

function verdict(score: number, notes = ""): AnchorVerdict {
  return {
    score,
    notes,
    verdict: score >= KEYFRAME_EDIT_PASS_THRESHOLD ? "pass" : "fail",
  };
}

describe("parseAnchorVerdict", () => {
  it("parses a passing verdict", () => {
    const out = parseAnchorVerdict(
      JSON.stringify({ score: 5, notes: "clean", verdict: "pass" }),
    );
    expect(out).toEqual({ score: 5, notes: "clean", verdict: "pass" });
  });

  it("derives verdict from score regardless of model output", () => {
    const out = parseAnchorVerdict(
      // Model says "pass" but score is 3 → we force fail.
      JSON.stringify({ score: 3, notes: "meh", verdict: "pass" }),
    );
    expect(out.verdict).toBe("fail");
  });

  it("rounds non-integer scores", () => {
    const out = parseAnchorVerdict(
      JSON.stringify({ score: 4.6, notes: "", verdict: "pass" }),
    );
    expect(out.score).toBe(5);
  });

  it("accepts string scores", () => {
    const out = parseAnchorVerdict(
      JSON.stringify({ score: "4", notes: "", verdict: "pass" }),
    );
    expect(out.score).toBe(4);
  });

  it("rejects out-of-range scores", () => {
    expect(() =>
      parseAnchorVerdict(JSON.stringify({ score: 6, notes: "" })),
    ).toThrow(KeyframeEditError);
    expect(() =>
      parseAnchorVerdict(JSON.stringify({ score: 0, notes: "" })),
    ).toThrow(KeyframeEditError);
  });

  it("rejects malformed JSON", () => {
    expect(() => parseAnchorVerdict("not json")).toThrow(KeyframeEditError);
  });
});

describe("anchorVerifierPrompt", () => {
  it("embeds the instruction", () => {
    const out = anchorVerifierPrompt("recolor the car");
    expect(out).toContain("recolor the car");
    expect(out).toContain("Score 1-5");
    expect(out).toContain("verdict=\"pass\" if score >= 4");
  });
});

describe("editKeyframe", () => {
  it("returns on the first attempt when verifier scores >= 4", async () => {
    const runModel = vi.fn(async () => "https://cdn/edit-1.png");
    const verifyAnchor = vi.fn(async () => verdict(5, "clean"));

    const out = await editKeyframe(BASE_INPUT, { runModel, verifyAnchor });

    expect(out.attempts).toBe(1);
    expect(out.retried).toBe(false);
    expect(out.editedImageUrl).toBe("https://cdn/edit-1.png");
    expect(out.verdict.score).toBe(5);
    expect(out.modelVersion).toBe(KARD_REPLICATE_MODELS.fluxKontextPro.version);
    expect(runModel).toHaveBeenCalledTimes(1);
    expect(verifyAnchor).toHaveBeenCalledTimes(1);
  });

  it("retries once with a perturbed seed when the first attempt fails", async () => {
    const seeds: number[] = [];
    const runModel = vi.fn(async (_ref: string, opts: { input: object }) => {
      const input = opts.input as Record<string, unknown>;
      seeds.push(input.seed as number);
      return seeds.length === 1 ? "https://cdn/edit-1.png" : "https://cdn/edit-2.png";
    });
    const verifyAnchor = vi
      .fn<(url: string, instruction: string) => Promise<AnchorVerdict>>()
      .mockResolvedValueOnce(verdict(2, "no change"))
      .mockResolvedValueOnce(verdict(5, "clean"));

    const out = await editKeyframe(
      { ...BASE_INPUT, seed: 42 },
      { runModel, verifyAnchor },
    );

    expect(out.attempts).toBe(2);
    expect(out.retried).toBe(true);
    expect(out.editedImageUrl).toBe("https://cdn/edit-2.png");
    expect(out.verdict.score).toBe(5);
    expect(seeds).toEqual([42, 43]); // baseSeed, baseSeed+1
  });

  it("returns the best-scoring attempt if all attempts fail the threshold", async () => {
    const runModel = vi
      .fn<(ref: string, opts: { input: object }) => Promise<unknown>>()
      .mockResolvedValueOnce("https://cdn/edit-1.png")
      .mockResolvedValueOnce("https://cdn/edit-2.png");
    const verifyAnchor = vi
      .fn<(url: string, instruction: string) => Promise<AnchorVerdict>>()
      .mockResolvedValueOnce(verdict(3, "partial"))
      .mockResolvedValueOnce(verdict(2, "worse"));

    const out = await editKeyframe(BASE_INPUT, { runModel, verifyAnchor });

    expect(out.attempts).toBe(KEYFRAME_EDIT_MAX_ATTEMPTS);
    expect(out.retried).toBe(true);
    expect(out.editedImageUrl).toBe("https://cdn/edit-1.png"); // higher score
    expect(out.verdict.score).toBe(3);
    expect(out.attempts_log).toHaveLength(2);
  });

  it("passes depth as control_image only when provided", async () => {
    const calls: Record<string, unknown>[] = [];
    const runModel = vi.fn(async (_ref: string, opts: { input: object }) => {
      calls.push(opts.input as Record<string, unknown>);
      return "https://cdn/edit.png";
    });
    const verifyAnchor = vi.fn(async () => verdict(5));

    await editKeyframe(BASE_INPUT, { runModel, verifyAnchor });
    expect(calls[0].control_image).toBeUndefined();

    await editKeyframe(
      { ...BASE_INPUT, depthImageUrl: "https://cdn/depth.png" },
      { runModel, verifyAnchor },
    );
    expect(calls[1].control_image).toBe("https://cdn/depth.png");
  });

  it("uses aspect_ratio='match_input_image' by default and honours overrides", async () => {
    const calls: Record<string, unknown>[] = [];
    const runModel = vi.fn(async (_ref: string, opts: { input: object }) => {
      calls.push(opts.input as Record<string, unknown>);
      return "https://cdn/edit.png";
    });
    const verifyAnchor = vi.fn(async () => verdict(5));

    await editKeyframe(BASE_INPUT, { runModel, verifyAnchor });
    expect(calls[0].aspect_ratio).toBe("match_input_image");

    await editKeyframe(
      { ...BASE_INPUT, aspect_ratio: "9:16" },
      { runModel, verifyAnchor },
    );
    expect(calls[1].aspect_ratio).toBe("9:16");
  });

  it("wraps Replicate errors as KeyframeEditError(flux_api_failed)", async () => {
    const runModel = vi.fn(async () => {
      throw new Error("boom");
    });
    const verifyAnchor = vi.fn();

    await expect(
      editKeyframe(BASE_INPUT, { runModel, verifyAnchor }),
    ).rejects.toMatchObject({
      name: "KeyframeEditError",
      code: "flux_api_failed",
    });
    expect(verifyAnchor).not.toHaveBeenCalled();
  });

  it("raises flux_empty_output when Replicate returns no URL", async () => {
    const runModel = vi.fn(async () => null);
    const verifyAnchor = vi.fn();

    await expect(
      editKeyframe(BASE_INPUT, { runModel, verifyAnchor }),
    ).rejects.toMatchObject({
      name: "KeyframeEditError",
      code: "flux_empty_output",
    });
  });

  it("rejects missing required inputs", async () => {
    await expect(
      editKeyframe({ ...BASE_INPUT, anchorImageUrl: "" }, {}),
    ).rejects.toMatchObject({ code: "invalid_input" });
    await expect(
      editKeyframe({ ...BASE_INPUT, maskImageUrl: "" }, {}),
    ).rejects.toMatchObject({ code: "invalid_input" });
    await expect(
      editKeyframe({ ...BASE_INPUT, instruction: "   " }, {}),
    ).rejects.toMatchObject({ code: "invalid_input" });
  });

  it("10-anchor gate: ≥8/10 pass on the first attempt with mocked verifier", async () => {
    // Simulates the end-condition: 10 recolor anchors with a simulated
    // Flux Kontext output; mocked verifier scores match the reliability
    // target (8 pass ≥4, 2 below → retry). The test proves the handler
    // aggregates correctly; real-model eval lives in evals/.
    const scores = [5, 4, 5, 5, 4, 5, 5, 4, 2, 2] as const;
    let firstAttempts = 0;

    for (let i = 0; i < scores.length; i++) {
      const baseScore = scores[i];
      const runModel = vi.fn(async () => `https://cdn/edit-${i}.png`);
      const verifyAnchor = vi
        .fn<(url: string, instruction: string) => Promise<AnchorVerdict>>()
        .mockResolvedValueOnce(verdict(baseScore))
        // Retries always land below threshold for the 2 failing cases in
        // this stub — we only care about the first-attempt count.
        .mockResolvedValueOnce(verdict(2));

      const out = await editKeyframe(
        {
          ...BASE_INPUT,
          instruction: `recolor anchor ${i}`,
        },
        { runModel, verifyAnchor },
      );
      if (!out.retried) firstAttempts += 1;
    }
    expect(firstAttempts).toBeGreaterThanOrEqual(8);
  });
});

// Silence TS about unused imports on some compilers.
void (({} as EditKeyframeDeps));
