import { describe, it, expect, vi } from "vitest";
import type { Json } from "@/types/db";
import { sceneDetect } from "./scene-detect";
import { memoryVideosRepo } from "./describe-video";
import { IntelError, type VideoRow } from "@/lib/repo/videos";

function makeVideo(overrides: Partial<VideoRow> = {}): VideoRow {
  return {
    id: "vid-scene",
    project_id: "proj",
    video_url: "https://example.test/clip.mp4",
    storage_key: null,
    duration_s: 10,
    aspect_ratio: "16:9",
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

describe("sceneDetect", () => {
  it("splits a detected 2-shot clip and persists shots with thumbnails", async () => {
    const repo = memoryVideosRepo([makeVideo()]);
    const detectShotsFn = vi.fn(async () => [
      { index: 0, start_s: 0, end_s: 2 },
      { index: 1, start_s: 2, end_s: 5 },
    ]);
    const sampleThumbnail = vi.fn(async () => Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    const uploadThumbnail = vi.fn(async (video_id: string, shot: { index: number }) => ({
      url: `https://signed.test/${video_id}/${shot.index}.png`,
      storage_key: `thumbs/${video_id}/${shot.index}.png`,
    }));

    const out = await sceneDetect(
      { video_id: "vid-scene" },
      { repo, detectShotsFn, sampleThumbnail, uploadThumbnail },
    );

    expect(out.shots).toEqual([
      {
        index: 0,
        start_s: 0,
        end_s: 2,
        thumbnail_url: "https://signed.test/vid-scene/0.png",
      },
      {
        index: 1,
        start_s: 2,
        end_s: 5,
        thumbnail_url: "https://signed.test/vid-scene/1.png",
      },
    ]);
    expect(sampleThumbnail).toHaveBeenCalledTimes(2);
    expect(uploadThumbnail).toHaveBeenCalledTimes(2);

    // setShots persisted via the repo — fetch back and confirm.
    const updated = await repo.getById("vid-scene");
    const meta = updated.shot_metadata_json as unknown as {
      shots: Array<{ index: number; thumbnail_storage_key: string }>;
    };
    expect(meta.shots).toHaveLength(2);
    expect(meta.shots[1].thumbnail_storage_key).toBe("thumbs/vid-scene/1.png");
  });

  it("falls back to a single shot spanning the clip when no cuts are found", async () => {
    const repo = memoryVideosRepo([makeVideo({ duration_s: 7 })]);
    const out = await sceneDetect(
      { video_id: "vid-scene" },
      {
        repo,
        detectShotsFn: async () => [],
        sampleThumbnail: async () => Buffer.from([0]),
        uploadThumbnail: async () => ({ url: "u", storage_key: "k" }),
      },
    );
    expect(out.shots).toHaveLength(1);
    expect(out.shots[0]).toMatchObject({ index: 0, start_s: 0, end_s: 7 });
  });

  it("still persists shot boundaries when a thumbnail fails", async () => {
    const repo = memoryVideosRepo([makeVideo()]);
    const out = await sceneDetect(
      { video_id: "vid-scene" },
      {
        repo,
        detectShotsFn: async () => [
          { index: 0, start_s: 0, end_s: 5 },
        ],
        sampleThumbnail: async () => {
          throw new Error("ffmpeg EIO");
        },
        uploadThumbnail: async () => ({ url: "u", storage_key: "k" }),
      },
    );
    expect(out.shots).toEqual([
      { index: 0, start_s: 0, end_s: 5, thumbnail_url: null },
    ]);
  });

  it("raises video_not_found via the repo contract", async () => {
    const repo = memoryVideosRepo([]);
    await expect(() =>
      sceneDetect({ video_id: "missing" }, { repo }),
    ).rejects.toMatchObject({ code: "video_not_found" });
  });

  it("wraps unknown detection errors as codec_unsupported", async () => {
    const repo = memoryVideosRepo([makeVideo()]);
    await expect(() =>
      sceneDetect(
        { video_id: "vid-scene" },
        {
          repo,
          detectShotsFn: async () => {
            throw new Error("bad codec");
          },
        },
      ),
    ).rejects.toMatchObject({ code: "codec_unsupported" });
  });

  it("surfaces IntelError untouched", async () => {
    const repo = memoryVideosRepo([makeVideo()]);
    await expect(() =>
      sceneDetect(
        { video_id: "vid-scene" },
        {
          repo,
          detectShotsFn: async () => {
            throw new IntelError("ffmpeg_failed", "boom");
          },
        },
      ),
    ).rejects.toMatchObject({ code: "ffmpeg_failed" });
  });

  it("validates input via zod", async () => {
    await expect(() => sceneDetect({}, {})).rejects.toThrow();
  });
});
