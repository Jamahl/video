import { describe, expect, it, vi } from "vitest";

import {
  DEPTH_ANY_VIDEO_MODEL,
  DEPTH_ANY_VIDEO_REF,
  DEPTH_ANY_VIDEO_VERSION,
  DepthRunError,
  coerceOutputUrl,
  runDepthAnyVideo,
} from "./depth";
import { BUCKETS, SIGNED_URL_TTL_SECONDS } from "@/lib/clients/supabase";
import type { UploadResult } from "@/lib/storage";

function makeUploadResult(path: string): UploadResult {
  return {
    bucket: BUCKETS.depth,
    path,
    fullPath: `${BUCKETS.depth}/${path}`,
    supabaseUri: `supabase://${BUCKETS.depth}/${path}`,
    storageKey: `${BUCKETS.depth}/${path}`,
  };
}

function makeDeps(overrides: Parameters<typeof runDepthAnyVideo>[1] = {}) {
  const runModel = vi.fn().mockResolvedValue("https://replicate.example/out.mp4");
  const fetchOutput = vi.fn().mockResolvedValue(new ArrayBuffer(16));
  const upload = vi
    .fn()
    .mockImplementation(async (path: string) => makeUploadResult(path));
  const sign = vi.fn().mockResolvedValue("https://signed.example/depth.mp4");
  return {
    runModel,
    fetchOutput,
    upload,
    sign,
    randomId: () => "fixed-id",
    ...overrides,
  };
}

describe("runDepthAnyVideo", () => {
  it("pins the Depth-Any-Video model + version", () => {
    expect(DEPTH_ANY_VIDEO_MODEL).toBe("chenxwh/depth-any-video");
    expect(DEPTH_ANY_VIDEO_VERSION).toMatch(/^[0-9a-f]{64}$/);
    expect(DEPTH_ANY_VIDEO_REF).toBe(
      `${DEPTH_ANY_VIDEO_MODEL}:${DEPTH_ANY_VIDEO_VERSION}`,
    );
  });

  it("runs the pinned model in video mode and uploads via uploadObject to the depth bucket", async () => {
    const deps = makeDeps();
    const res = await runDepthAnyVideo(
      { videoUrl: "https://fixtures.example/in.mp4" },
      deps,
    );

    expect(deps.runModel).toHaveBeenCalledWith(DEPTH_ANY_VIDEO_REF, {
      input: {
        input_image_or_video: "https://fixtures.example/in.mp4",
        input_is_video: true,
        num_frames: 32,
        max_resolution: 1024,
      },
    });
    expect(deps.fetchOutput).toHaveBeenCalledWith("https://replicate.example/out.mp4");
    expect(deps.upload).toHaveBeenCalledWith(
      "fixed-id/depth.mp4",
      expect.any(ArrayBuffer),
      "video/mp4",
    );
    expect(deps.sign).toHaveBeenCalledWith(
      "fixed-id/depth.mp4",
      SIGNED_URL_TTL_SECONDS.playback,
    );
    expect(res).toEqual({
      depthAssetUrl: "https://signed.example/depth.mp4",
      storageKey: `${BUCKETS.depth}/fixed-id/depth.mp4`,
      path: "fixed-id/depth.mp4",
      bucket: BUCKETS.depth,
      modelRef: DEPTH_ANY_VIDEO_REF,
      modelVersion: DEPTH_ANY_VIDEO_VERSION,
    });
  });

  it("rejects odd num_frames per model schema", async () => {
    await expect(
      runDepthAnyVideo(
        { videoUrl: "https://x/in.mp4", numFrames: 31 },
        makeDeps(),
      ),
    ).rejects.toBeInstanceOf(DepthRunError);
  });

  it("rejects empty videoUrl", async () => {
    await expect(
      runDepthAnyVideo({ videoUrl: "" }, makeDeps()),
    ).rejects.toBeInstanceOf(DepthRunError);
  });

  it("wraps replicate errors as DepthRunError with depth_api_failed code", async () => {
    const deps = makeDeps({
      runModel: vi.fn().mockRejectedValue(new Error("boom")),
    });
    const err = await runDepthAnyVideo(
      { videoUrl: "https://x/in.mp4" },
      deps,
    ).catch((e) => e);
    expect(err).toBeInstanceOf(DepthRunError);
    expect(err.code).toBe("depth_api_failed");
    expect(err.cause).toBeInstanceOf(Error);
  });

  it("fails when replicate returns no usable output", async () => {
    const deps = makeDeps({ runModel: vi.fn().mockResolvedValue({}) });
    await expect(
      runDepthAnyVideo({ videoUrl: "https://x/in.mp4" }, deps),
    ).rejects.toBeInstanceOf(DepthRunError);
  });

  it("surfaces upload failures as DepthRunError", async () => {
    const deps = makeDeps({
      upload: vi.fn().mockRejectedValue(new Error("supabase 500")),
    });
    await expect(
      runDepthAnyVideo({ videoUrl: "https://x/in.mp4" }, deps),
    ).rejects.toBeInstanceOf(DepthRunError);
  });

  it("surfaces signing failures as DepthRunError", async () => {
    const deps = makeDeps({
      sign: vi.fn().mockRejectedValue(new Error("signed url 500")),
    });
    await expect(
      runDepthAnyVideo({ videoUrl: "https://x/in.mp4" }, deps),
    ).rejects.toBeInstanceOf(DepthRunError);
  });
});

describe("coerceOutputUrl", () => {
  it("accepts a raw string", () => {
    expect(coerceOutputUrl("https://r/out.mp4")).toBe("https://r/out.mp4");
  });

  it("unwraps arrays", () => {
    expect(coerceOutputUrl(["https://r/out.mp4"])).toBe("https://r/out.mp4");
  });

  it("reads .url() on a Replicate FileOutput-like object", () => {
    const fo = { url: () => new URL("https://r/out.mp4") };
    expect(coerceOutputUrl(fo)).toBe("https://r/out.mp4");
  });

  it("reads a .url string field", () => {
    expect(coerceOutputUrl({ url: "https://r/out.mp4" })).toBe(
      "https://r/out.mp4",
    );
  });

  it("returns null for unknown shapes", () => {
    expect(coerceOutputUrl(42)).toBeNull();
    expect(coerceOutputUrl({})).toBeNull();
  });
});
