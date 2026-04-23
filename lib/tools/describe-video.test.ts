import { describe, it, expect, vi } from "vitest";
import type { Json } from "@/types/db";
import {
  describeVideo,
  DESCRIBE_VIDEO_KEYFRAMES_BY_DETAIL,
  memoryVideosRepo,
} from "./describe-video";
import { IntelError, type VideoRow } from "@/lib/repo/videos";

function makeVideo(overrides: Partial<VideoRow> = {}): VideoRow {
  return {
    id: "vid-1",
    project_id: "proj-1",
    video_url: "https://example.test/vid.mp4",
    storage_key: "videos/vid-1.mp4",
    duration_s: 10,
    aspect_ratio: "9:16",
    source_type: "upload",
    thumb_url: null,
    shot_metadata_json: {} as Json,
    created_at: "2026-01-01T00:00:00Z",
    parent_id: null,
    prompt: null,
    subject_lora_url: null,
    ...overrides,
  };
}

const fakeFrames = [
  { index: 0, t_s: 1.25, png: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0]) },
  { index: 1, t_s: 3.75, png: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 1]) },
];

describe("describeVideo", () => {
  it("returns cached output without running ffmpeg or vision", async () => {
    const cachedPayload = {
      summary: "A woman walks through a neon Tokyo street at night.",
      objects: ["red jacket", "neon sign"],
      shots: [],
    };
    const repo = memoryVideosRepo([makeVideo()]);
    // Seed the cache with a matching request hash so the read short-circuits.
    // `describeVideo` always hashes with the same inputs, so we can pre-fill
    // via the repo's write method.
    await repo.writeShotMetadataCache(
      "vid-1",
      await firstHash("vid-1", "videos/vid-1.mp4"),
      cachedPayload as unknown as Json,
    );

    const sampleFrames = vi.fn();
    const callVision = vi.fn();

    const out = await describeVideo(
      { video_id: "vid-1", detail: "brief" },
      { repo, sampleFrames, callVision },
    );

    expect(out.cached).toBe(true);
    expect(out.summary).toBe(cachedPayload.summary);
    expect(out.objects).toEqual(cachedPayload.objects);
    expect(sampleFrames).not.toHaveBeenCalled();
    expect(callVision).not.toHaveBeenCalled();
  });

  it("runs vision + writes cache on miss", async () => {
    const repo = memoryVideosRepo([makeVideo()]);
    const writeSpy = vi.spyOn(repo, "writeShotMetadataCache");
    const sampleFrames = vi.fn(async () => fakeFrames);
    const callVision = vi.fn(async () => ({
      summary: "Generated description.",
      objects: ["coffee cup"],
      shots: [],
    }));

    const out = await describeVideo(
      { video_id: "vid-1", detail: "brief" },
      { repo, sampleFrames, callVision },
    );

    expect(out.cached).toBe(false);
    expect(sampleFrames).toHaveBeenCalledWith(
      "https://example.test/vid.mp4",
      DESCRIBE_VIDEO_KEYFRAMES_BY_DETAIL.brief,
    );
    expect(callVision).toHaveBeenCalledOnce();
    expect(writeSpy).toHaveBeenCalledOnce();
    const [videoId, hash, payload] = writeSpy.mock.calls[0];
    expect(videoId).toBe("vid-1");
    expect(hash).toMatch(/^[0-9a-f]{32}$/);
    expect((payload as { summary: string }).summary).toBe("Generated description.");
  });

  it("asks for 4 frames on brief, 8 on full", async () => {
    const repo = memoryVideosRepo([makeVideo()]);
    const sampleFrames = vi.fn(async () => fakeFrames);
    const callVision = vi.fn(async () => ({ summary: "x", objects: [], shots: [] }));
    await describeVideo(
      { video_id: "vid-1", detail: "full" },
      { repo, sampleFrames, callVision },
    );
    expect(sampleFrames).toHaveBeenCalledWith(expect.any(String), 8);
  });

  it("wraps vision errors as IntelError", async () => {
    const repo = memoryVideosRepo([makeVideo()]);
    await expect(() =>
      describeVideo(
        { video_id: "vid-1", detail: "brief" },
        {
          repo,
          sampleFrames: async () => fakeFrames,
          callVision: async () => {
            throw new IntelError("vision_api_failed", "boom");
          },
        },
      ),
    ).rejects.toMatchObject({ code: "vision_api_failed" });
  });

  it("raises video_not_found via the repo contract", async () => {
    const repo = memoryVideosRepo([]);
    await expect(() =>
      describeVideo({ video_id: "nope", detail: "brief" }, { repo }),
    ).rejects.toMatchObject({ code: "video_not_found" });
  });

  it("validates input via zod", async () => {
    await expect(() => describeVideo({ detail: "brief" }, {})).rejects.toThrow();
  });
});

// The hash the handler will compute for the default video. Kept in one place
// so we don't have to import crypto into each assertion site.
async function firstHash(video_id: string, storage_key: string | null) {
  const { describeVideoRequestHash } = await import("@/lib/intel/request-hash");
  return describeVideoRequestHash({
    video_id,
    storage_key,
    detail: "brief",
    n_keyframes: 4,
  });
}
