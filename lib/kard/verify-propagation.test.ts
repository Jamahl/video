import { describe, expect, it, vi } from "vitest";

import { IntelError } from "@/lib/repo/videos";
import type { VerifyEditOutput, VerifyFramePair } from "@/lib/tools/verify-edit";

import { verifyPropagation } from "./verify-propagation";

function pair(t_s: number): VerifyFramePair {
  return {
    t_s,
    original: Buffer.from(`src@${t_s}`),
    edited: Buffer.from(`edited@${t_s}`),
  };
}

describe("verifyPropagation", () => {
  it("samples paired frames, calls vision, and passes verdict through", async () => {
    const samplePairedFrames = vi.fn(
      async (src: string, ed: string, n: number) => {
        expect(src).toBe("https://cdn/src.mp4");
        expect(ed).toBe("https://cdn/prop.mp4");
        return Array.from({ length: n }, (_, i) => pair(i + 1));
      },
    );
    const callVision = vi.fn<
      (p: string, f: VerifyFramePair[]) => Promise<VerifyEditOutput>
    >(async (prompt, frames) => {
      expect(prompt).toContain("make jacket green");
      expect(frames).toHaveLength(4);
      return { verdict: "pass", score: 5, notes: "clean" };
    });

    const out = await verifyPropagation(
      {
        sourceVideoUrl: "https://cdn/src.mp4",
        propagatedVideoUrl: "https://cdn/prop.mp4",
        instruction: "make jacket green",
      },
      { samplePairedFrames, callVision },
    );
    expect(out).toEqual({ verdict: "pass", score: 5, notes: "clean" });
    expect(samplePairedFrames).toHaveBeenCalledWith(
      "https://cdn/src.mp4",
      "https://cdn/prop.mp4",
      4,
    );
  });

  it("derives fail verdict from score <4 even when model says pass", async () => {
    const samplePairedFrames = vi.fn(async () => [pair(1)]);
    const callVision = vi.fn(async () => ({
      verdict: "pass" as const,
      score: 3,
      notes: "partial",
    }));
    const out = await verifyPropagation(
      {
        sourceVideoUrl: "s",
        propagatedVideoUrl: "p",
        instruction: "x",
      },
      { samplePairedFrames, callVision },
    );
    expect(out.verdict).toBe("fail");
  });

  it("respects a custom keyframes override", async () => {
    const samplePairedFrames = vi.fn(async (_s, _e, n: number) =>
      Array.from({ length: n }, (_, i) => pair(i)),
    );
    const callVision = vi.fn(async () => ({
      verdict: "pass" as const,
      score: 5,
      notes: "",
    }));
    await verifyPropagation(
      {
        sourceVideoUrl: "s",
        propagatedVideoUrl: "p",
        instruction: "x",
        keyframes: 6,
      },
      { samplePairedFrames, callVision },
    );
    expect(samplePairedFrames).toHaveBeenCalledWith("s", "p", 6);
  });

  it("rejects missing inputs", async () => {
    await expect(
      verifyPropagation({
        sourceVideoUrl: "",
        propagatedVideoUrl: "p",
        instruction: "x",
      }),
    ).rejects.toThrow(IntelError);
    await expect(
      verifyPropagation({
        sourceVideoUrl: "s",
        propagatedVideoUrl: "",
        instruction: "x",
      }),
    ).rejects.toThrow(IntelError);
    await expect(
      verifyPropagation({
        sourceVideoUrl: "s",
        propagatedVideoUrl: "p",
        instruction: "   ",
      }),
    ).rejects.toThrow(IntelError);
  });

  it("surfaces ffmpeg_failed when sampler returns zero pairs", async () => {
    const samplePairedFrames = vi.fn(async () => []);
    const callVision = vi.fn();
    await expect(
      verifyPropagation(
        {
          sourceVideoUrl: "s",
          propagatedVideoUrl: "p",
          instruction: "x",
        },
        { samplePairedFrames, callVision },
      ),
    ).rejects.toMatchObject({ code: "ffmpeg_failed" });
    expect(callVision).not.toHaveBeenCalled();
  });
});
