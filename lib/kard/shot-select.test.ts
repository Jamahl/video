import { describe, expect, it, vi } from "vitest";

import { IntelError, type VideosRepo, type VideoRow } from "@/lib/repo/videos";
import type { Json } from "@/types/db";
import type { Shot } from "@/lib/intel/scene-detect";
import { BUCKETS } from "@/lib/clients/supabase";

import {
  CONTAINS_THRESHOLD,
  parseShotVlm,
  probeTimestampsForShot,
  selectShots,
  type ShotVlmResult,
} from "./shot-select";

const VIDEO_ID = "22222222-2222-2222-2222-222222222222";

function stubVideoRow(overrides: Partial<VideoRow> = {}): VideoRow {
  return {
    id: VIDEO_ID,
    project_id: "proj-1",
    source_type: "upload",
    parent_id: null,
    prompt: null,
    video_url: "https://cdn/video.mp4",
    thumb_url: null,
    storage_key: `${BUCKETS.videos}/${VIDEO_ID}/src.mp4`,
    duration_s: 30,
    aspect_ratio: "9:16",
    shot_metadata_json: {} as Json,
    subject_lora_url: null,
    created_at: new Date().toISOString(),
    ...overrides,
  } as VideoRow;
}

function stubRepo(video: VideoRow): VideosRepo {
  return {
    async getById(id) {
      if (id !== video.id) {
        throw new IntelError("video_not_found", `no video ${id}`);
      }
      return video;
    },
    async getPlaybackUrl() {
      return "https://cdn/video.mp4";
    },
    readShotMetadataCache() {
      return undefined;
    },
    async writeShotMetadataCache() {
      /* noop */
    },
    async setShots() {
      /* noop */
    },
  };
}

const THREE_SHOTS: Shot[] = [
  { index: 0, start_s: 0, end_s: 10 },
  { index: 1, start_s: 10, end_s: 20 },
  { index: 2, start_s: 20, end_s: 30 },
];

describe("probeTimestampsForShot", () => {
  it("returns ¼ and ¾ timestamps for a normal shot", () => {
    const ts = probeTimestampsForShot({ index: 0, start_s: 10, end_s: 20 });
    expect(ts).toHaveLength(2);
    expect(ts[0]).toBeCloseTo(13.333, 3);
    expect(ts[1]).toBeCloseTo(16.667, 3);
  });

  it("degenerates to a single start-anchored probe on zero-length shots", () => {
    const ts = probeTimestampsForShot({ index: 0, start_s: 5, end_s: 5 });
    expect(ts).toEqual([5]);
  });

  it("clamps to >= 0 for malformed shots", () => {
    const ts = probeTimestampsForShot({ index: 0, start_s: -2, end_s: -5 });
    expect(ts).toEqual([0]);
  });
});

describe("parseShotVlm", () => {
  it("parses a well-formed response", () => {
    const out = parseShotVlm(
      JSON.stringify({ contains: true, confidence: 0.9, reason: "red jacket visible" }),
    );
    expect(out).toEqual({ contains: true, confidence: 0.9, reason: "red jacket visible" });
  });

  it("clamps confidence to [0, 1]", () => {
    const out = parseShotVlm(JSON.stringify({ contains: true, confidence: 1.7 }));
    expect(out.confidence).toBe(1);
  });

  it("throws on malformed JSON", () => {
    expect(() => parseShotVlm("not json")).toThrow(IntelError);
  });

  it("throws on non-object JSON", () => {
    expect(() => parseShotVlm("42")).toThrow(IntelError);
  });
});

describe("selectShots", () => {
  it("selects only the shot(s) containing the object (gate: 3-shot, target in shot 2)", async () => {
    const video = stubVideoRow();
    const repo = stubRepo(video);
    const detectShotsFn = vi.fn(async () => THREE_SHOTS);
    const sampleFrame = vi.fn(async (_url: string, t_s: number) =>
      Buffer.from(`frame@${t_s}`),
    );
    // Target is the "red jacket" which only appears in shot with index 1.
    const checkShot = vi.fn(
      async (frames: Buffer[], target: string): Promise<ShotVlmResult> => {
        expect(target).toBe("the red jacket");
        const tag = frames[0]?.toString("utf8") ?? "";
        const tSec = Number.parseFloat(tag.replace("frame@", ""));
        // frames@ [3.33, 6.66] → shot 0; [13.33, 16.66] → shot 1; [23.33, 26.66] → shot 2.
        const inShot1 = tSec >= 10 && tSec < 20;
        return {
          contains: inShot1,
          confidence: inShot1 ? 0.95 : 0.05,
          reason: inShot1 ? "red jacket clearly visible" : "no jacket in view",
        };
      },
    );

    const out = await selectShots(
      { video_id: VIDEO_ID, object_description: "the red jacket" },
      { repo, detectShotsFn, sampleFrame, checkShot },
    );

    expect(out.source).toBe("scene_detect");
    expect(out.selected).toEqual([1]);
    expect(out.per_shot).toHaveLength(3);
    expect(out.per_shot.map((s) => s.contains)).toEqual([false, true, false]);
    expect(checkShot).toHaveBeenCalledTimes(3);
    expect(sampleFrame).toHaveBeenCalledTimes(6); // 3 shots × 2 frames each
  });

  it("prefers an explicit `shots` arg over scene_detect and metadata", async () => {
    const video = stubVideoRow({
      shot_metadata_json: {
        shots: [
          { index: 0, start_s: 0, end_s: 5 },
          { index: 1, start_s: 5, end_s: 10 },
        ],
      } as Json,
    });
    const repo = stubRepo(video);
    const detectShotsFn = vi.fn(async () => THREE_SHOTS);
    const sampleFrame = vi.fn(async () => Buffer.from("frame"));
    const checkShot = vi.fn(
      async (): Promise<ShotVlmResult> => ({
        contains: true,
        confidence: 1,
        reason: "yes",
      }),
    );

    const out = await selectShots(
      {
        video_id: VIDEO_ID,
        object_description: "x",
        shots: [{ index: 7, start_s: 2, end_s: 4 }],
      },
      { repo, detectShotsFn, sampleFrame, checkShot },
    );

    expect(out.source).toBe("arg");
    expect(out.selected).toEqual([7]);
    expect(detectShotsFn).not.toHaveBeenCalled();
  });

  it("reads cached shot_metadata.shots when no arg and skips scene_detect", async () => {
    const video = stubVideoRow({
      shot_metadata_json: {
        shots: [
          { index: 0, start_s: 0, end_s: 15 },
          { index: 1, start_s: 15, end_s: 30 },
        ],
      } as Json,
    });
    const repo = stubRepo(video);
    const detectShotsFn = vi.fn(async () => THREE_SHOTS);
    const sampleFrame = vi.fn(async () => Buffer.from("frame"));
    const checkShot = vi
      .fn<
        (frames: Buffer[], target: string) => Promise<ShotVlmResult>
      >()
      .mockResolvedValueOnce({ contains: false, confidence: 0, reason: "no" })
      .mockResolvedValueOnce({ contains: true, confidence: 0.8, reason: "yes" });

    const out = await selectShots(
      { video_id: VIDEO_ID, object_description: "x" },
      { repo, detectShotsFn, sampleFrame, checkShot },
    );

    expect(out.source).toBe("metadata");
    expect(out.selected).toEqual([1]);
    expect(detectShotsFn).not.toHaveBeenCalled();
  });

  it("short-circuits single-shot clips without a VLM call", async () => {
    const video = stubVideoRow();
    const repo = stubRepo(video);
    const detectShotsFn = vi.fn(async () => []); // no cuts → fallback_single
    const sampleFrame = vi.fn(async () => Buffer.from("frame"));
    const checkShot = vi.fn(async (): Promise<ShotVlmResult> => ({
      contains: false,
      confidence: 0,
      reason: "",
    }));

    const out = await selectShots(
      { video_id: VIDEO_ID, object_description: "x" },
      { repo, detectShotsFn, sampleFrame, checkShot },
    );

    expect(out.source).toBe("fallback_single");
    expect(out.selected).toEqual([0]);
    expect(checkShot).not.toHaveBeenCalled();
    expect(sampleFrame).not.toHaveBeenCalled();
  });

  it("filters shots with low VLM confidence even when contains=true", async () => {
    const video = stubVideoRow();
    const repo = stubRepo(video);
    const detectShotsFn = vi.fn(async () => THREE_SHOTS);
    const sampleFrame = vi.fn(async () => Buffer.from("frame"));
    const checkShot = vi
      .fn<
        (frames: Buffer[], target: string) => Promise<ShotVlmResult>
      >()
      .mockResolvedValueOnce({
        contains: true,
        confidence: CONTAINS_THRESHOLD - 0.01,
        reason: "maybe",
      })
      .mockResolvedValueOnce({
        contains: true,
        confidence: 0.99,
        reason: "clearly",
      })
      .mockResolvedValueOnce({
        contains: false,
        confidence: 0.99,
        reason: "no",
      });

    const out = await selectShots(
      { video_id: VIDEO_ID, object_description: "x" },
      { repo, detectShotsFn, sampleFrame, checkShot },
    );

    expect(out.selected).toEqual([1]);
  });

  it("throws object_not_found_in_any_shot when zero shots contain the target", async () => {
    const video = stubVideoRow();
    const repo = stubRepo(video);
    const detectShotsFn = vi.fn(async () => THREE_SHOTS);
    const sampleFrame = vi.fn(async () => Buffer.from("frame"));
    const checkShot = vi.fn(async (): Promise<ShotVlmResult> => ({
      contains: false,
      confidence: 0,
      reason: "nope",
    }));

    await expect(
      selectShots(
        { video_id: VIDEO_ID, object_description: "a unicorn" },
        { repo, detectShotsFn, sampleFrame, checkShot },
      ),
    ).rejects.toMatchObject({ name: "IntelError", code: "vision_api_failed" });
  });

  it("requires video_id and object_description", async () => {
    await expect(
      selectShots({ video_id: "", object_description: "x" }),
    ).rejects.toThrow(IntelError);
    await expect(
      selectShots({ video_id: VIDEO_ID, object_description: "   " }),
    ).rejects.toThrow(IntelError);
  });

  it("surfaces ffmpeg sampling failures as IntelError(ffmpeg_failed)", async () => {
    const video = stubVideoRow();
    const repo = stubRepo(video);
    const detectShotsFn = vi.fn(async () => THREE_SHOTS);
    const sampleFrame = vi.fn(async () => {
      throw new Error("boom");
    });
    const checkShot = vi.fn(async (): Promise<ShotVlmResult> => ({
      contains: false,
      confidence: 0,
      reason: "",
    }));

    await expect(
      selectShots(
        { video_id: VIDEO_ID, object_description: "x" },
        { repo, detectShotsFn, sampleFrame, checkShot },
      ),
    ).rejects.toMatchObject({ name: "IntelError", code: "ffmpeg_failed" });
  });
});
