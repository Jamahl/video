import { describe, expect, it, vi } from "vitest";

import {
  coerceOutputUrl,
  refineMatte,
  RvmError,
  RVM_OUTPUT_TYPES,
} from "@/lib/mask/rvm";
import { REPLICATE_MODELS, modelId } from "@/lib/mask/versions";

function makeDeps(overrides: Parameters<typeof refineMatte>[1] = {}) {
  const runModel = vi.fn().mockResolvedValue("https://replicate.example/matte.mp4");
  return { runModel, ...overrides };
}

describe("refineMatte", () => {
  it("pins the arielreplicate/robust_video_matting version", () => {
    expect(REPLICATE_MODELS.rvm.slug).toBe("arielreplicate/robust_video_matting");
    expect(REPLICATE_MODELS.rvm.version).toMatch(/^[0-9a-f]{64}$/);
  });

  it("calls Replicate with input_video + default alpha-mask output_type", async () => {
    const runModel = vi.fn().mockResolvedValue("https://replicate.example/matte.mp4");
    const res = await refineMatte(
      { videoUrl: "https://fixtures.example/src.mp4" },
      { runModel },
    );

    expect(runModel).toHaveBeenCalledWith(modelId("rvm"), {
      input: {
        input_video: "https://fixtures.example/src.mp4",
        output_type: "alpha-mask",
      },
    });
    expect(res).toEqual({
      matteUrl: "https://replicate.example/matte.mp4",
      maskVideoUrl: undefined,
      outputType: "alpha-mask",
      modelRef: modelId("rvm"),
      modelVersion: REPLICATE_MODELS.rvm.version,
    });
  });

  it("echoes maskVideoUrl through to the result (never sent to Replicate)", async () => {
    const runModel = vi.fn().mockResolvedValue("https://replicate.example/matte.mp4");
    const res = await refineMatte(
      {
        videoUrl: "https://src/in.mp4",
        maskVideoUrl: "https://sam2/mask.webm",
      },
      { runModel },
    );
    expect(res.maskVideoUrl).toBe("https://sam2/mask.webm");
    const call = runModel.mock.calls[0];
    const passedInput = (call[1] as { input: Record<string, unknown> }).input;
    expect(passedInput).not.toHaveProperty("mask");
    expect(passedInput).not.toHaveProperty("mask_video");
  });

  it("forwards outputType when caller overrides it", async () => {
    const runModel = vi.fn().mockResolvedValue("https://r/matte.mp4");
    await refineMatte(
      { videoUrl: "https://x/in.mp4", outputType: "green-screen" },
      { runModel },
    );
    expect(runModel).toHaveBeenCalledWith(
      modelId("rvm"),
      expect.objectContaining({
        input: expect.objectContaining({ output_type: "green-screen" }),
      }),
    );
  });

  it.each(RVM_OUTPUT_TYPES.map((t) => [t]))(
    "accepts the documented output type %s",
    async (outputType) => {
      const res = await refineMatte(
        { videoUrl: "https://x/in.mp4", outputType },
        makeDeps(),
      );
      expect(res.outputType).toBe(outputType);
    },
  );

  it("rejects unknown outputType", async () => {
    await expect(
      refineMatte(
        {
          videoUrl: "https://x/in.mp4",
          outputType: "not-a-real-type" as unknown as (typeof RVM_OUTPUT_TYPES)[number],
        },
        makeDeps(),
      ),
    ).rejects.toBeInstanceOf(RvmError);
  });

  it("rejects empty videoUrl", async () => {
    await expect(
      refineMatte({ videoUrl: "" }, makeDeps()),
    ).rejects.toBeInstanceOf(RvmError);
  });

  it("wraps replicate errors as RvmError with rvm_api_failed code", async () => {
    const deps = makeDeps({
      runModel: vi.fn().mockRejectedValue(new Error("boom")),
    });
    const err = await refineMatte(
      { videoUrl: "https://x/in.mp4" },
      deps,
    ).catch((e) => e);
    expect(err).toBeInstanceOf(RvmError);
    expect(err.code).toBe("rvm_api_failed");
    expect(err.cause).toBeInstanceOf(Error);
  });

  it("fails when replicate returns no usable output", async () => {
    const deps = makeDeps({ runModel: vi.fn().mockResolvedValue({}) });
    await expect(
      refineMatte({ videoUrl: "https://x/in.mp4" }, deps),
    ).rejects.toBeInstanceOf(RvmError);
  });

  it("unwraps FileOutput-shaped responses", async () => {
    const deps = makeDeps({
      runModel: vi.fn().mockResolvedValue([
        { url: () => new URL("https://r/matte.mp4") },
      ]),
    });
    const res = await refineMatte(
      { videoUrl: "https://x/in.mp4" },
      deps,
    );
    expect(res.matteUrl).toBe("https://r/matte.mp4");
  });
});

describe("coerceOutputUrl", () => {
  it("accepts a raw string", () => {
    expect(coerceOutputUrl("https://r/out.mp4")).toBe("https://r/out.mp4");
  });
  it("unwraps arrays", () => {
    expect(coerceOutputUrl(["https://r/out.mp4"])).toBe("https://r/out.mp4");
  });
  it("reads .url() on a FileOutput-like object", () => {
    expect(coerceOutputUrl({ url: () => new URL("https://r/out.mp4") })).toBe(
      "https://r/out.mp4",
    );
  });
  it("reads a .url string field", () => {
    expect(coerceOutputUrl({ url: "https://r/out.mp4" })).toBe(
      "https://r/out.mp4",
    );
  });
  it("returns null for unknown shapes", () => {
    expect(coerceOutputUrl(42)).toBeNull();
    expect(coerceOutputUrl({})).toBeNull();
    expect(coerceOutputUrl(null)).toBeNull();
  });
});
