import { describe, expect, it, vi } from "vitest";

import type { MaskRow } from "@/lib/repo/masks";
import type { VideoRow, VideosRepo } from "@/lib/repo/videos";
import { BUCKETS } from "@/lib/clients/supabase";

import {
  computePointQualityScore,
  correctMask,
  hashClick,
  MaskCorrectError,
  type CorrectMaskDeps,
  type CorrectMaskInput,
} from "./correct";
import { PNG_MAGIC } from "./png-size";

const VIDEO_ID = "22222222-2222-2222-2222-222222222222";

function stubVideoRow(): VideoRow {
  return {
    id: VIDEO_ID,
    project_id: "proj-1",
    source_type: "upload",
    parent_id: null,
    prompt: null,
    video_url: null,
    thumb_url: null,
    storage_key: `${BUCKETS.videos}/${VIDEO_ID}/src.mp4`,
    duration_s: 10,
    aspect_ratio: "9:16",
    shot_metadata_json: {},
    subject_lora_url: null,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  } as unknown as VideoRow;
}

function makeVideosRepo(url = "https://signed/src.mp4"): VideosRepo {
  return {
    async getById() {
      return stubVideoRow();
    },
    async getPlaybackUrl() {
      return url;
    },
    readShotMetadataCache() {
      return undefined;
    },
    async writeShotMetadataCache() {},
    async setShots() {},
  } as unknown as VideosRepo;
}

function makeMaskRow(overrides: Partial<MaskRow> = {}): MaskRow {
  return {
    id: "mask-p1",
    video_id: VIDEO_ID,
    object_description: "point",
    prompt_hash: "h",
    source: "point",
    sam2_output_url: null,
    quality_score: null,
    coverage_frames: null,
    created_at: new Date().toISOString(),
    ...overrides,
  } as unknown as MaskRow;
}

function fattBytes(): Uint8Array {
  return new Uint8Array(8_000);
}

function pngBytes(width: number, height: number): Uint8Array {
  const buf = new Uint8Array(32);
  buf.set(PNG_MAGIC, 0);
  buf[12] = 0x49;
  buf[13] = 0x48;
  buf[14] = 0x44;
  buf[15] = 0x52;
  buf[16] = (width >>> 24) & 0xff;
  buf[17] = (width >>> 16) & 0xff;
  buf[18] = (width >>> 8) & 0xff;
  buf[19] = width & 0xff;
  buf[20] = (height >>> 24) & 0xff;
  buf[21] = (height >>> 16) & 0xff;
  buf[22] = (height >>> 8) & 0xff;
  buf[23] = height & 0xff;
  return buf;
}

/** Build a fetch stub that returns different bodies depending on URL. */
function fetchSwitch(map: Record<string, Uint8Array | number>): typeof fetch {
  return vi.fn(async (url: string | URL | Request) => {
    const key = Object.keys(map).find((k) => String(url).includes(k));
    if (!key) throw new Error(`unexpected fetch ${String(url)}`);
    const v = map[key];
    if (typeof v === "number") {
      return new Response(null, { status: v, statusText: "ERR" });
    }
    return new Response(v.buffer as ArrayBuffer, { status: 200 });
  }) as unknown as typeof fetch;
}

function makeDeps(over: Partial<CorrectMaskDeps> = {}): CorrectMaskDeps {
  return {
    extractAnchorFrame: vi.fn(async () => ({
      imageUrl: "https://cdn/anchor.png",
      tSeconds: 0,
      frameIndex: 0,
    })),
    propagateFromPoint: vi.fn(async () => ({
      maskVideoUrl: "https://cdn/sam2.webm",
      outputs: ["https://cdn/sam2.webm"],
      clickFrameIndex: 0,
      clickCoordinate: { x: 0, y: 0 },
    })),
    refine: vi.fn(async () => ({
      matteUrl: "https://cdn/rvm.mp4",
      outputType: "alpha-mask" as const,
      modelRef: "ariel/rvm:v",
      modelVersion: "v",
    })),
    upload: vi.fn(async (path: string) => ({
      bucket: BUCKETS.masks,
      path,
      fullPath: `${BUCKETS.masks}/${path}`,
      supabaseUri: `supabase://${BUCKETS.masks}/${path}`,
      storageKey: `${BUCKETS.masks}/${path}`,
    })),
    sign: vi.fn(async (p: string) => `https://signed/${p}`),
    createMaskRow: vi.fn(async () => makeMaskRow()) as CorrectMaskDeps["createMaskRow"],
    fetch: fetchSwitch({
      "anchor.png": pngBytes(1080, 1920),
      "rvm.mp4": fattBytes(),
    }),
    videosRepo: makeVideosRepo(),
    ...over,
  };
}

const baseInput: CorrectMaskInput = {
  video_id: VIDEO_ID,
  x_pct: 50,
  y_pct: 25,
  frame_t: 0,
  object_description: "red jacket",
};

describe("correctMask — happy path", () => {
  it("runs anchor-size probe → SAM2 point → RVM → upload → createMask(source='point')", async () => {
    const deps = makeDeps();
    const out = await correctMask(baseInput, deps);

    expect(out.mask_id).toBe("mask-p1");
    expect(out.click_px).toEqual({ x: 540, y: 480 });
    expect(out.frame_size).toEqual({ width: 1080, height: 1920 });
    expect(out.quality_score).toBe(0.9);
    expect(out.sam2_selection_url).toBe("https://cdn/sam2.webm");
    expect(out.matte_source_url).toBe("https://cdn/rvm.mp4");
    expect(out.storage_key).toMatch(
      new RegExp(`^${BUCKETS.masks}/${VIDEO_ID}/point_[0-9a-f]{64}/matte\\.mp4$`),
    );
    expect(out.mask_url).toBe(`https://signed/${out.storage_key.slice(BUCKETS.masks.length + 1)}`);

    expect(deps.propagateFromPoint).toHaveBeenCalledWith(
      "https://signed/src.mp4",
      { x: 540, y: 480 },
      0,
    );
    expect(deps.refine).toHaveBeenCalledWith(
      {
        videoUrl: "https://signed/src.mp4",
        maskVideoUrl: "https://cdn/sam2.webm",
        outputType: "alpha-mask",
      },
      {},
    );
    expect(deps.createMaskRow).toHaveBeenCalledWith(
      expect.objectContaining({
        video_id: VIDEO_ID,
        object_description: "red jacket",
        source: "point",
        prompt_hash: hashClick(baseInput),
        quality_score: 0.9,
      }),
    );
  });

  it("skips the PNG probe when caller passes frame_width + frame_height", async () => {
    const extractAnchorFrame = vi.fn();
    const deps = makeDeps({
      extractAnchorFrame: extractAnchorFrame as unknown as CorrectMaskDeps["extractAnchorFrame"],
      // No anchor in fetch map — proves we skipped the probe.
      fetch: fetchSwitch({ "rvm.mp4": fattBytes() }),
    });
    const out = await correctMask(
      { ...baseInput, frame_width: 640, frame_height: 360 },
      deps,
    );
    expect(extractAnchorFrame).not.toHaveBeenCalled();
    expect(out.frame_size).toEqual({ width: 640, height: 360 });
    expect(out.click_px).toEqual({ x: 320, y: 90 });
  });

  it("falls back to a synthesized object_description when caller omits it", async () => {
    const deps = makeDeps();
    await correctMask({ ...baseInput, object_description: undefined }, deps);
    const arg = (deps.createMaskRow as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(arg.object_description).toMatch(/^point\(50\.0%,25\.0%,t=0\.00s\)$/);
  });
});

describe("correctMask — validation", () => {
  it("rejects x_pct / y_pct outside 0–100", async () => {
    const deps = makeDeps();
    await expect(
      correctMask({ ...baseInput, x_pct: -1 }, deps),
    ).rejects.toBeInstanceOf(MaskCorrectError);
    await expect(
      correctMask({ ...baseInput, y_pct: 101 }, deps),
    ).rejects.toBeInstanceOf(MaskCorrectError);
  });
  it("rejects negative frame_t", async () => {
    const deps = makeDeps();
    const err = await correctMask(
      { ...baseInput, frame_t: -0.1 },
      deps,
    ).catch((e) => e);
    expect(err).toBeInstanceOf(MaskCorrectError);
    expect((err as MaskCorrectError).code).toBe("invalid_input");
  });
});

describe("correctMask — failure modes", () => {
  it("surfaces low_confidence_mask on tiny matte", async () => {
    const deps = makeDeps({
      fetch: fetchSwitch({
        "anchor.png": pngBytes(1080, 1920),
        "rvm.mp4": new Uint8Array(16),
      }),
    });
    const err = await correctMask(baseInput, deps).catch((e) => e);
    expect(err).toBeInstanceOf(MaskCorrectError);
    expect((err as MaskCorrectError).code).toBe("low_confidence_mask");
  });

  it("wraps SAM2 failures as sam2_api_failed", async () => {
    const deps = makeDeps({
      propagateFromPoint: vi.fn().mockRejectedValue(new Error("429 throttled")),
    });
    const err = await correctMask(baseInput, deps).catch((e) => e);
    expect((err as MaskCorrectError).code).toBe("sam2_api_failed");
  });

  it("wraps RVM failures as rvm_api_failed", async () => {
    const deps = makeDeps({
      refine: vi.fn().mockRejectedValue(new Error("rvm down")),
    });
    const err = await correctMask(baseInput, deps).catch((e) => e);
    expect((err as MaskCorrectError).code).toBe("rvm_api_failed");
  });

  it("surfaces frame_size_probe_failed when anchor bytes aren't a PNG", async () => {
    const deps = makeDeps({
      fetch: fetchSwitch({
        "anchor.png": new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]),
        "rvm.mp4": fattBytes(),
      }),
    });
    const err = await correctMask(baseInput, deps).catch((e) => e);
    expect((err as MaskCorrectError).code).toBe("frame_size_probe_failed");
  });

  it("surfaces download_failed on 4xx from Replicate CDN", async () => {
    const deps = makeDeps({
      fetch: fetchSwitch({
        "anchor.png": pngBytes(1080, 1920),
        "rvm.mp4": 403,
      }),
    });
    const err = await correctMask(baseInput, deps).catch((e) => e);
    expect((err as MaskCorrectError).code).toBe("download_failed");
  });
});

describe("hashClick + computePointQualityScore", () => {
  it("hashClick is stable and distinguishes distinct clicks", () => {
    const a = hashClick(baseInput);
    const b = hashClick({ ...baseInput });
    expect(a).toBe(b);
    expect(hashClick({ ...baseInput, x_pct: 51 })).not.toBe(a);
    expect(hashClick({ ...baseInput, frame_t: 0.5 })).not.toBe(a);
  });
  it("computePointQualityScore: 0 for empty, 0.9 for non-empty", () => {
    expect(computePointQualityScore({ matteBytes: 100 })).toBe(0);
    expect(computePointQualityScore({ matteBytes: 50_000 })).toBe(0.9);
  });
});
