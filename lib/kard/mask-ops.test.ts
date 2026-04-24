import { describe, expect, it, vi } from "vitest";

import { BUCKETS } from "@/lib/clients/supabase";

import {
  MaskOpsError,
  buildInvertFfmpegArgs,
  invertMaskVideo,
  type InvertMaskVideoDeps,
} from "./mask-ops";

function makeDeps(): Required<InvertMaskVideoDeps> {
  return {
    runFfmpegInvert: vi.fn(async () => {}),
    upload: vi.fn(async (bucket, path) => ({
      bucket: bucket as "masks",
      path,
      fullPath: `${bucket}/${path}`,
      supabaseUri: `supabase://${bucket}/${path}`,
      storageKey: `${bucket}/${path}`,
    })),
    sign: vi.fn(async (bucket, path) => `https://signed.example/${bucket}/${path}`),
    makeTempDir: vi.fn(async () => "/tmp/mask-invert-test"),
    cleanupTempDir: vi.fn(async () => {}),
    readFile: vi.fn(async () => new Uint8Array([9, 9, 9])),
  };
}

describe("buildInvertFfmpegArgs", () => {
  it("uses the negate filter on the provided input + output", () => {
    const args = buildInvertFfmpegArgs("https://cdn/mask.mp4", "/tmp/out.mp4");
    expect(args).toContain("-vf");
    const vfIdx = args.indexOf("-vf");
    expect(args[vfIdx + 1]).toBe("negate");
    // input then output
    const iIdx = args.indexOf("-i");
    expect(args[iIdx + 1]).toBe("https://cdn/mask.mp4");
    expect(args.at(-1)).toBe("/tmp/out.mp4");
  });

  it("drops audio and forces yuv420p for playability", () => {
    const args = buildInvertFfmpegArgs("s", "o");
    expect(args).toContain("-an");
    expect(args).toContain("yuv420p");
  });
});

describe("invertMaskVideo", () => {
  it("runs ffmpeg, uploads to masks bucket, signs, returns the inverted URL", async () => {
    const deps = makeDeps();
    const out = await invertMaskVideo(
      {
        maskVideoUrl: "https://cdn/mask.mp4",
        video_id: "vid-1",
        job_id: "job-1",
      },
      deps,
    );

    expect(out.maskVideoUrl).toContain("/inverted/");
    expect(out.storageKey).toContain(BUCKETS.masks);
    expect(deps.runFfmpegInvert).toHaveBeenCalledTimes(1);
    expect(deps.upload).toHaveBeenCalledTimes(1);
    const uploadArgs = (deps.upload as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(uploadArgs[0]).toBe(BUCKETS.masks);
    expect(uploadArgs[1]).toBe("vid-1/inverted/job-1.mp4");
    expect(uploadArgs[3]).toMatchObject({ contentType: "video/mp4" });
  });

  it("always cleans up the temp dir — even on ffmpeg failure", async () => {
    const deps = makeDeps();
    (deps.runFfmpegInvert as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      new Error("ffmpeg died"),
    );
    await expect(
      invertMaskVideo(
        { maskVideoUrl: "m", video_id: "v", job_id: "j" },
        deps,
      ),
    ).rejects.toMatchObject({ code: "mask_invert_failed" });
    expect(deps.cleanupTempDir).toHaveBeenCalled();
  });

  it("rejects missing inputs with mask_invert_invalid_input", async () => {
    await expect(
      invertMaskVideo({ maskVideoUrl: "", video_id: "v", job_id: "j" }, {}),
    ).rejects.toMatchObject({ code: "mask_invert_invalid_input" });
    await expect(
      invertMaskVideo({ maskVideoUrl: "m", video_id: "", job_id: "j" }, {}),
    ).rejects.toMatchObject({ code: "mask_invert_invalid_input" });
    await expect(
      invertMaskVideo({ maskVideoUrl: "m", video_id: "v", job_id: "" }, {}),
    ).rejects.toMatchObject({ code: "mask_invert_invalid_input" });
  });

  it("wraps non-Error throws into mask_invert_failed", async () => {
    const deps = makeDeps();
    (deps.runFfmpegInvert as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      "string error",
    );
    await expect(
      invertMaskVideo(
        { maskVideoUrl: "m", video_id: "v", job_id: "j" },
        deps,
      ),
    ).rejects.toMatchObject({ code: "mask_invert_failed" });
  });
});

describe("MaskOpsError", () => {
  it("carries a code and name", () => {
    const e = new MaskOpsError("mask_invert_failed", "x");
    expect(e.code).toBe("mask_invert_failed");
    expect(e.name).toBe("MaskOpsError");
  });
});
