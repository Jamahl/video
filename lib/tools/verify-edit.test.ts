import { describe, it, expect, vi } from "vitest";
import type { Json } from "@/types/db";
import {
  parseVerifierResponse,
  reconcileVerdict,
  verifyEdit,
  VERIFY_EDIT_KEYFRAMES,
} from "./verify-edit";
import { memoryVideosRepo } from "./describe-video";
import { IntelError, type VideoRow } from "@/lib/repo/videos";

function makeVideo(id: string, overrides: Partial<VideoRow> = {}): VideoRow {
  return {
    id,
    project_id: "proj",
    video_url: `https://example.test/${id}.mp4`,
    storage_key: null,
    duration_s: 10,
    aspect_ratio: "9:16",
    source_type: "upload",
    shot_metadata_json: {} as Json,
    created_at: "2026-01-01T00:00:00Z",
    parent_id: null,
    prompt: null,
    subject_lora_url: null,
    thumb_url: null,
    ...overrides,
  };
}

const png = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
const fakePairs = [
  { t_s: 1, original: png, edited: png },
  { t_s: 3, original: png, edited: png },
];

describe("parseVerifierResponse", () => {
  it("accepts well-formed JSON", () => {
    expect(
      parseVerifierResponse({ score: 5, verdict: "pass", notes: "clean" }),
    ).toEqual({ verdict: "pass", score: 5, notes: "clean" });
  });

  it("derives verdict from score when the model omits it", () => {
    expect(parseVerifierResponse({ score: 3, notes: "partial" })).toEqual({
      verdict: "fail",
      score: 3,
      notes: "partial",
    });
  });

  it("rounds floating scores into the 1-5 range", () => {
    expect(parseVerifierResponse({ score: 3.7, verdict: "pass", notes: "" })).toMatchObject({
      score: 4,
    });
  });

  it("rejects scores outside 1-5", () => {
    expect(() => parseVerifierResponse({ score: 0, verdict: "fail" })).toThrow(
      IntelError,
    );
    expect(() => parseVerifierResponse({ score: 7, verdict: "pass" })).toThrow(
      IntelError,
    );
  });

  it("rejects non-object payloads", () => {
    expect(() => parseVerifierResponse("nope")).toThrow(IntelError);
  });
});

describe("reconcileVerdict", () => {
  it("flips pass→fail when score < 4", () => {
    expect(
      reconcileVerdict({ verdict: "pass", score: 3, notes: "x" }),
    ).toEqual({ verdict: "fail", score: 3, notes: "x" });
  });

  it("leaves pass intact when score >= 4", () => {
    expect(
      reconcileVerdict({ verdict: "pass", score: 5, notes: "y" }),
    ).toEqual({ verdict: "pass", score: 5, notes: "y" });
  });

  it("flips fail→pass when score >= 4", () => {
    expect(
      reconcileVerdict({ verdict: "fail", score: 4, notes: "shippable" }),
    ).toEqual({ verdict: "pass", score: 4, notes: "shippable" });
  });
});

describe("verifyEdit", () => {
  it("returns the reconciled verifier output end-to-end", async () => {
    const repo = memoryVideosRepo([makeVideo("parent"), makeVideo("edited")]);
    const callVision = vi.fn(async () => ({
      verdict: "pass" as const,
      score: 4,
      notes: "ok",
    }));
    const out = await verifyEdit(
      {
        parent_video_id: "parent",
        edited_video_id: "edited",
        instruction: "make the jacket green",
      },
      {
        repo,
        samplePairedFrames: async () => fakePairs,
        callVision,
      },
    );
    expect(out).toEqual({ verdict: "pass", score: 4, notes: "ok" });
    expect(callVision).toHaveBeenCalledOnce();
  });

  it("flips self-inconsistent verdicts to match score", async () => {
    const repo = memoryVideosRepo([makeVideo("parent"), makeVideo("edited")]);
    const out = await verifyEdit(
      {
        parent_video_id: "parent",
        edited_video_id: "edited",
        instruction: "x",
      },
      {
        repo,
        samplePairedFrames: async () => fakePairs,
        callVision: async () => ({ verdict: "pass", score: 2, notes: "broken" }),
      },
    );
    expect(out.verdict).toBe("fail");
    expect(out.score).toBe(2);
  });

  it("resolves mask preview url via the injected hook when mask_id is present", async () => {
    const repo = memoryVideosRepo([makeVideo("parent"), makeVideo("edited")]);
    const resolveMaskPreviewUrl = vi.fn(async () => "https://m.test/p.png");
    const callVision = vi.fn(async () => ({
      verdict: "fail" as const,
      score: 1,
      notes: "",
    }));
    await verifyEdit(
      {
        parent_video_id: "parent",
        edited_video_id: "edited",
        instruction: "x",
        mask_id: "mask-1",
      },
      {
        repo,
        resolveMaskPreviewUrl,
        samplePairedFrames: async () => fakePairs,
        callVision,
      },
    );
    expect(resolveMaskPreviewUrl).toHaveBeenCalledWith("mask-1");
  });

  it("asks the sampler for 4 paired frames by default", async () => {
    const repo = memoryVideosRepo([makeVideo("parent"), makeVideo("edited")]);
    const samplePairedFrames = vi.fn(async () => fakePairs);
    await verifyEdit(
      {
        parent_video_id: "parent",
        edited_video_id: "edited",
        instruction: "x",
      },
      {
        repo,
        samplePairedFrames,
        callVision: async () => ({ verdict: "pass", score: 5, notes: "" }),
      },
    );
    expect(samplePairedFrames).toHaveBeenCalledWith(
      expect.any(String),
      expect.any(String),
      VERIFY_EDIT_KEYFRAMES,
    );
  });

  it("raises video_not_found for a missing parent", async () => {
    const repo = memoryVideosRepo([makeVideo("edited")]);
    await expect(() =>
      verifyEdit(
        {
          parent_video_id: "missing",
          edited_video_id: "edited",
          instruction: "x",
        },
        { repo },
      ),
    ).rejects.toMatchObject({ code: "video_not_found" });
  });

  it("wraps vision errors as vision_api_failed", async () => {
    const repo = memoryVideosRepo([makeVideo("parent"), makeVideo("edited")]);
    await expect(() =>
      verifyEdit(
        {
          parent_video_id: "parent",
          edited_video_id: "edited",
          instruction: "x",
        },
        {
          repo,
          samplePairedFrames: async () => fakePairs,
          callVision: async () => {
            throw new IntelError("vision_api_failed", "boom");
          },
        },
      ),
    ).rejects.toMatchObject({ code: "vision_api_failed" });
  });

  it("validates input via zod", async () => {
    await expect(() => verifyEdit({}, {})).rejects.toThrow();
  });
});
