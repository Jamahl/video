import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  clearHandlers,
  dispatchTool,
  registerHandler,
  setJobsRepo,
  type DispatchContext,
} from "@/lib/tools/dispatch";
import { InMemoryJobsRepo } from "@/lib/tools/jobs-repo";
import type { GroundResult } from "@/lib/mask/types";
import type { MaskRow } from "@/lib/repo/masks";
import type { VideosRepo, VideoRow } from "@/lib/repo/videos";
import type { LongJobMessage } from "@/lib/tools/types";
import { BUCKETS } from "@/lib/clients/supabase";

import {
  computeQualityScore,
  hashPrompt,
  makeMaskObjectHandler,
} from "./mask-object";

const VIDEO_ID = "11111111-1111-1111-1111-111111111111";
const PROMPT = "red jacket";

function stubGrounded(
  overrides: Partial<GroundResult> = {},
): GroundResult {
  const base: GroundResult = {
    bbox: { x1: 100, y1: 100, x2: 300, y2: 400 },
    label: "red jacket",
    confidence: 1,
    candidates: [
      {
        bbox: { x1: 100, y1: 100, x2: 300, y2: 400 },
        label: "red jacket",
        areaPx: 60_000,
      },
    ],
    anchor: {
      imageUrl: "https://cdn/anchor-0.png",
      tSeconds: 0,
      frameIndex: 0,
    },
    frameSize: { width: 1080, height: 1920 },
  };
  return { ...base, ...overrides };
}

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
  };
}

function makeMaskRow(overrides: Partial<MaskRow> = {}): MaskRow {
  return {
    id: "mask-1",
    video_id: VIDEO_ID,
    object_description: PROMPT,
    prompt_hash: hashPrompt(VIDEO_ID, PROMPT),
    source: "text",
    sam2_output_url: null,
    quality_score: null,
    coverage_frames: null,
    created_at: new Date().toISOString(),
    ...overrides,
  } as unknown as MaskRow;
}

function fetchReturning(bytes: Uint8Array, status = 200): typeof fetch {
  return vi.fn(async () =>
    new Response(bytes.buffer as ArrayBuffer, {
      status,
      statusText: status === 200 ? "OK" : "ERR",
    }),
  ) as unknown as typeof fetch;
}

function fattBytes(): Uint8Array {
  // 8 KB — safely above MIN_MATTE_BYTES=4 KB sanity floor.
  return new Uint8Array(8_000);
}

describe("mask_object handler — happy path", () => {
  let repo: InMemoryJobsRepo;

  beforeEach(() => {
    repo = new InMemoryJobsRepo();
    setJobsRepo(repo);
    clearHandlers();
  });

  it("runs Florence-2 → SAM2 → RVM → upload → createMask and returns the PRD shape", async () => {
    const ground = vi.fn().mockResolvedValue(stubGrounded());
    const propagate = vi.fn().mockResolvedValue({
      maskVideoUrl: "https://cdn/sam2.webm",
      outputs: ["https://cdn/sam2.webm"],
      clickFrameIndex: 0,
      clickCoordinate: { x: 200, y: 250 },
    });
    const refine = vi.fn().mockResolvedValue({
      matteUrl: "https://cdn/rvm.mp4",
      outputType: "alpha-mask",
      modelRef: "arielreplicate/robust_video_matting:abc",
      modelVersion: "abc",
    });
    const upload = vi.fn().mockImplementation(async (path: string) => ({
      bucket: BUCKETS.masks,
      path,
      fullPath: `${BUCKETS.masks}/${path}`,
      supabaseUri: `supabase://${BUCKETS.masks}/${path}`,
      storageKey: `${BUCKETS.masks}/${path}`,
    }));
    const sign = vi.fn(async (p: string) => `https://signed/${p}`);
    const createMaskRow = vi.fn().mockResolvedValue(makeMaskRow());

    const handler = makeMaskObjectHandler({
      ground,
      propagate,
      refine,
      upload,
      sign,
      createMaskRow,
      fetch: fetchReturning(fattBytes()),
      videosRepo: makeVideosRepo(),
    });
    registerHandler("mask_object", { class: "intelligence", run: handler });

    const events: LongJobMessage[] = [];
    const ctx: DispatchContext = {
      project_id: "proj-1",
      video_id: VIDEO_ID,
      request_id: "req-1",
      onEvent: (ev) => events.push(ev),
    };

    const res = await dispatchTool(
      "mask_object",
      { video_id: VIDEO_ID, object_description: PROMPT },
      ctx,
    );

    expect(res.ok).toBe(true);
    const out = res.result as Record<string, unknown>;
    expect(out.mask_id).toBe("mask-1");
    expect(out.mask_url).toBe(
      `https://signed/${VIDEO_ID}/${hashPrompt(VIDEO_ID, PROMPT)}/matte.mp4`,
    );
    expect(out.quality_score).toBe(1);
    expect(out.sam2_selection_url).toBe("https://cdn/sam2.webm");
    expect(out.anchor_frame_url).toBe("https://cdn/anchor-0.png");
    expect(out.florence_confidence).toBe(1);
    expect(out.cached).toBe(false);

    const stages = events.filter((e) => e.event === "stage").map((e) => e.stage);
    expect(stages).toEqual([
      "masking",
      "propagating",
      "compositing",
      "downloading",
      "verifying",
    ]);

    const row = repo.get(res.job_id)!;
    expect(row.status).toBe("succeeded");
    expect(row.stage_logs_json.map((e) => e.event)).toEqual([
      "started",
      "stage",
      "stage",
      "stage",
      "stage",
      "stage",
      "completed",
    ]);

    expect(ground).toHaveBeenCalledWith(
      "https://signed/src.mp4",
      PROMPT,
      0,
    );
    expect(propagate).toHaveBeenCalledWith(
      "https://signed/src.mp4",
      { x1: 100, y1: 100, x2: 300, y2: 400 },
      0,
    );
    expect(refine).toHaveBeenCalledWith(
      {
        videoUrl: "https://signed/src.mp4",
        maskVideoUrl: "https://cdn/sam2.webm",
        outputType: "alpha-mask",
      },
      {},
    );
    const uploadCall = upload.mock.calls[0];
    expect(uploadCall[0]).toMatch(/^.+\/[0-9a-f]{64}\/matte\.mp4$/);
    expect(uploadCall[2]).toBe("video/mp4");
    expect(createMaskRow).toHaveBeenCalledWith(
      expect.objectContaining({
        video_id: VIDEO_ID,
        object_description: PROMPT,
        source: "text",
        prompt_hash: hashPrompt(VIDEO_ID, PROMPT),
        quality_score: 1,
      }),
    );
  });
});

describe("mask_object handler — failure modes", () => {
  let repo: InMemoryJobsRepo;

  beforeEach(() => {
    repo = new InMemoryJobsRepo();
    setJobsRepo(repo);
    clearHandlers();
  });

  function makeHandlerWith(overrides: Partial<Parameters<typeof makeMaskObjectHandler>[0]> = {}) {
    const handler = makeMaskObjectHandler({
      ground: vi.fn().mockResolvedValue(stubGrounded()),
      propagate: vi.fn().mockResolvedValue({
        maskVideoUrl: "https://cdn/sam2.webm",
        outputs: ["https://cdn/sam2.webm"],
        clickFrameIndex: 0,
        clickCoordinate: { x: 200, y: 250 },
      }),
      refine: vi.fn().mockResolvedValue({
        matteUrl: "https://cdn/rvm.mp4",
        outputType: "alpha-mask",
        modelRef: "arielreplicate/robust_video_matting:abc",
        modelVersion: "abc",
      }),
      upload: vi.fn(async (path: string) => ({
        bucket: BUCKETS.masks,
        path,
        fullPath: `${BUCKETS.masks}/${path}`,
        supabaseUri: `supabase://${BUCKETS.masks}/${path}`,
        storageKey: `${BUCKETS.masks}/${path}`,
      })),
      sign: vi.fn(async (p: string) => `https://signed/${p}`),
      createMaskRow: vi.fn().mockResolvedValue(makeMaskRow()),
      fetch: fetchReturning(fattBytes()),
      videosRepo: makeVideosRepo(),
      ...overrides,
    });
    registerHandler("mask_object", { class: "intelligence", run: handler });
  }

  const ctx: DispatchContext = {
    project_id: "proj-1",
    video_id: VIDEO_ID,
    request_id: "req-1",
  };

  it("surfaces object_not_found when Florence-2 returns confidence=0", async () => {
    makeHandlerWith({
      ground: vi.fn().mockResolvedValue(
        stubGrounded({ confidence: 0, candidates: [] }),
      ),
    });
    const res = await dispatchTool(
      "mask_object",
      { video_id: VIDEO_ID, object_description: "hotdog" },
      ctx,
    );
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/object_not_found:hotdog/);
  });

  it("surfaces low_confidence_mask when RVM output is tiny", async () => {
    makeHandlerWith({ fetch: fetchReturning(new Uint8Array(8)) });
    const res = await dispatchTool(
      "mask_object",
      { video_id: VIDEO_ID, object_description: PROMPT },
      ctx,
    );
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/low_confidence_mask/);
  });

  it("surfaces sam2_api_failed when SAM2 throws", async () => {
    makeHandlerWith({
      propagate: vi.fn().mockRejectedValue(new Error("sam2 5xx")),
    });
    const res = await dispatchTool(
      "mask_object",
      { video_id: VIDEO_ID, object_description: PROMPT },
      ctx,
      { retry: { maxRetries: 0 } },
    );
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/sam2_api_failed: sam2 5xx/);
  });

  it("surfaces download errors when the matte fetch 4xxs", async () => {
    makeHandlerWith({ fetch: fetchReturning(fattBytes(), 403) });
    const res = await dispatchTool(
      "mask_object",
      { video_id: VIDEO_ID, object_description: PROMPT },
      ctx,
      { retry: { maxRetries: 0 } },
    );
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/download_failed: 403/);
  });
});

describe("computeQualityScore", () => {
  const minBytes = 4_000;
  it("returns 0 when florence confidence is 0", () => {
    expect(
      computeQualityScore({
        florenceConfidence: 0,
        matteBytes: 10_000,
        candidateCount: 1,
      }),
    ).toBe(0);
  });
  it("returns 0 when matte is below the sanity floor", () => {
    expect(
      computeQualityScore({
        florenceConfidence: 1,
        matteBytes: minBytes - 1,
        candidateCount: 1,
      }),
    ).toBe(0);
  });
  it("penalizes ambiguous groundings (multiple candidates)", () => {
    const score = computeQualityScore({
      florenceConfidence: 0.7,
      matteBytes: 10_000,
      candidateCount: 3,
    });
    expect(score).toBeCloseTo(0.6, 5);
  });
  it("passes single-candidate high-confidence groundings", () => {
    const score = computeQualityScore({
      florenceConfidence: 1,
      matteBytes: 10_000,
      candidateCount: 1,
    });
    expect(score).toBe(1);
  });
});

describe("hashPrompt", () => {
  it("is stable + case-insensitive on the description", () => {
    const a = hashPrompt(VIDEO_ID, "Red Jacket");
    const b = hashPrompt(VIDEO_ID, "  red jacket  ");
    expect(a).toBe(b);
  });
  it("changes when video_id or description differs", () => {
    expect(hashPrompt(VIDEO_ID, "a")).not.toBe(hashPrompt(VIDEO_ID, "b"));
    expect(hashPrompt("v1", "a")).not.toBe(hashPrompt("v2", "a"));
  });
});

describe("mask_object handler — MASK-6 cache", () => {
  let repo: InMemoryJobsRepo;

  beforeEach(() => {
    repo = new InMemoryJobsRepo();
    setJobsRepo(repo);
    clearHandlers();
  });

  it("returns the cached mask without invoking Florence-2 / SAM2 / RVM", async () => {
    const ground = vi.fn();
    const propagate = vi.fn();
    const refine = vi.fn();
    const upload = vi.fn();
    const fetchFn = vi.fn();
    const createMaskRow = vi.fn();
    const cachedHash = hashPrompt(VIDEO_ID, PROMPT);
    const cachedRow = makeMaskRow({
      id: "cached-mask-1",
      sam2_output_url: `${BUCKETS.masks}/${VIDEO_ID}/${cachedHash}/matte.mp4`,
      quality_score: 0.85,
      coverage_frames: 240,
      prompt_hash: cachedHash,
    });
    const findMaskByHash = vi.fn(async () => cachedRow);
    const signStorageKey = vi.fn(
      async (key: string) => `https://signed/cache/${key}`,
    );

    const handler = makeMaskObjectHandler({
      ground,
      propagate,
      refine,
      upload: upload as unknown as NonNullable<Parameters<typeof makeMaskObjectHandler>[0]>["upload"],
      fetch: fetchFn as unknown as typeof fetch,
      createMaskRow,
      findMaskByHash,
      signStorageKey,
      videosRepo: makeVideosRepo(),
    });
    registerHandler("mask_object", { class: "intelligence", run: handler });

    const events: LongJobMessage[] = [];
    const ctx: DispatchContext = {
      project_id: "proj-1",
      video_id: VIDEO_ID,
      request_id: "req-cache-hit",
      onEvent: (ev) => events.push(ev),
    };

    const started = Date.now();
    const res = await dispatchTool(
      "mask_object",
      { video_id: VIDEO_ID, object_description: PROMPT },
      ctx,
    );
    const elapsed = Date.now() - started;

    expect(res.ok).toBe(true);
    const out = res.result as Record<string, unknown>;
    expect(out.cached).toBe(true);
    expect(out.mask_id).toBe("cached-mask-1");
    expect(out.mask_url).toBe(
      `https://signed/cache/${BUCKETS.masks}/${VIDEO_ID}/${cachedHash}/matte.mp4`,
    );
    expect(out.quality_score).toBe(0.85);
    expect(out.coverage_frames).toBe(240);
    expect(out.prompt_hash).toBe(cachedHash);

    // Pipeline calls never fired.
    expect(ground).not.toHaveBeenCalled();
    expect(propagate).not.toHaveBeenCalled();
    expect(refine).not.toHaveBeenCalled();
    expect(upload).not.toHaveBeenCalled();
    expect(fetchFn).not.toHaveBeenCalled();
    expect(createMaskRow).not.toHaveBeenCalled();

    // Single signal stage emitted (verifying), pipeline stages absent.
    expect(events.filter((e) => e.event === "stage").map((e) => e.stage)).toEqual([
      "verifying",
    ]);

    // PRD MASK-6 latency target: cache hit returns in <200ms (mocks are
    // instantaneous, so this is a regression guard against slipping back
    // into the live pipeline by accident).
    expect(elapsed).toBeLessThan(200);
  });

  it("falls through to the full pipeline on cache miss", async () => {
    const findMaskByHash = vi.fn(async () => null);
    const ground = vi.fn().mockResolvedValue(stubGrounded());
    const propagate = vi.fn().mockResolvedValue({
      maskVideoUrl: "https://cdn/sam2.webm",
      outputs: ["https://cdn/sam2.webm"],
      clickFrameIndex: 0,
      clickCoordinate: { x: 200, y: 250 },
    });
    const refine = vi.fn().mockResolvedValue({
      matteUrl: "https://cdn/rvm.mp4",
      outputType: "alpha-mask",
      modelRef: "ariel/rvm:v",
      modelVersion: "v",
    });

    const handler = makeMaskObjectHandler({
      ground,
      propagate,
      refine,
      upload: vi.fn(async (path: string) => ({
        bucket: BUCKETS.masks,
        path,
        fullPath: `${BUCKETS.masks}/${path}`,
        supabaseUri: `supabase://${BUCKETS.masks}/${path}`,
        storageKey: `${BUCKETS.masks}/${path}`,
      })),
      sign: vi.fn(async (p: string) => `https://signed/${p}`),
      createMaskRow: vi.fn(async () => makeMaskRow()),
      fetch: fetchReturning(fattBytes()),
      findMaskByHash,
      videosRepo: makeVideosRepo(),
    });
    registerHandler("mask_object", { class: "intelligence", run: handler });

    const ctx: DispatchContext = {
      project_id: "proj-1",
      video_id: VIDEO_ID,
      request_id: "req-cache-miss",
    };

    const res = await dispatchTool(
      "mask_object",
      { video_id: VIDEO_ID, object_description: PROMPT },
      ctx,
    );

    expect(res.ok).toBe(true);
    expect(findMaskByHash).toHaveBeenCalledWith(VIDEO_ID, hashPrompt(VIDEO_ID, PROMPT));
    expect(ground).toHaveBeenCalledTimes(1);
    expect(propagate).toHaveBeenCalledTimes(1);
    expect(refine).toHaveBeenCalledTimes(1);
    const out = res.result as Record<string, unknown>;
    expect(out.cached).toBe(false);
  });

  it("falls through to the pipeline if the cache row has no sam2_output_url", async () => {
    const partialRow = makeMaskRow({
      id: "partial-row",
      sam2_output_url: null,
      prompt_hash: hashPrompt(VIDEO_ID, PROMPT),
    });
    const findMaskByHash = vi.fn(async () => partialRow);
    const ground = vi.fn().mockResolvedValue(stubGrounded());

    const handler = makeMaskObjectHandler({
      ground,
      propagate: vi.fn().mockResolvedValue({
        maskVideoUrl: "https://cdn/sam2.webm",
        outputs: ["https://cdn/sam2.webm"],
        clickFrameIndex: 0,
        clickCoordinate: { x: 0, y: 0 },
      }),
      refine: vi.fn().mockResolvedValue({
        matteUrl: "https://cdn/rvm.mp4",
        outputType: "alpha-mask",
        modelRef: "ariel/rvm:v",
        modelVersion: "v",
      }),
      upload: vi.fn(async (path: string) => ({
        bucket: BUCKETS.masks,
        path,
        fullPath: `${BUCKETS.masks}/${path}`,
        supabaseUri: `supabase://${BUCKETS.masks}/${path}`,
        storageKey: `${BUCKETS.masks}/${path}`,
      })),
      sign: vi.fn(async (p: string) => `https://signed/${p}`),
      createMaskRow: vi.fn(async () => makeMaskRow()),
      fetch: fetchReturning(fattBytes()),
      findMaskByHash,
      videosRepo: makeVideosRepo(),
    });
    registerHandler("mask_object", { class: "intelligence", run: handler });

    const res = await dispatchTool(
      "mask_object",
      { video_id: VIDEO_ID, object_description: PROMPT },
      { project_id: "proj-1", video_id: VIDEO_ID, request_id: "r" },
    );
    expect(res.ok).toBe(true);
    expect(ground).toHaveBeenCalledTimes(1);
    expect((res.result as Record<string, unknown>).cached).toBe(false);
  });

  it("treats findMaskByHash errors as a soft miss (logs + falls through)", async () => {
    const findMaskByHash = vi
      .fn()
      .mockRejectedValue(new Error("supabase 500"));
    const ground = vi.fn().mockResolvedValue(stubGrounded());

    const handler = makeMaskObjectHandler({
      ground,
      propagate: vi.fn().mockResolvedValue({
        maskVideoUrl: "https://cdn/sam2.webm",
        outputs: ["https://cdn/sam2.webm"],
        clickFrameIndex: 0,
        clickCoordinate: { x: 0, y: 0 },
      }),
      refine: vi.fn().mockResolvedValue({
        matteUrl: "https://cdn/rvm.mp4",
        outputType: "alpha-mask",
        modelRef: "ariel/rvm:v",
        modelVersion: "v",
      }),
      upload: vi.fn(async (path: string) => ({
        bucket: BUCKETS.masks,
        path,
        fullPath: `${BUCKETS.masks}/${path}`,
        supabaseUri: `supabase://${BUCKETS.masks}/${path}`,
        storageKey: `${BUCKETS.masks}/${path}`,
      })),
      sign: vi.fn(async (p: string) => `https://signed/${p}`),
      createMaskRow: vi.fn(async () => makeMaskRow()),
      fetch: fetchReturning(fattBytes()),
      findMaskByHash,
      videosRepo: makeVideosRepo(),
    });
    registerHandler("mask_object", { class: "intelligence", run: handler });

    const res = await dispatchTool(
      "mask_object",
      { video_id: VIDEO_ID, object_description: PROMPT },
      { project_id: "proj-1", video_id: VIDEO_ID, request_id: "r" },
    );
    expect(res.ok).toBe(true);
    expect(ground).toHaveBeenCalledTimes(1);
  });
});
