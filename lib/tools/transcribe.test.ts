import { describe, it, expect, vi } from "vitest";
import type { Json } from "@/types/db";
import { transcribe } from "./transcribe";
import { memoryVideosRepo } from "./describe-video";
import { IntelError, type VideoRow } from "@/lib/repo/videos";

function makeVideo(overrides: Partial<VideoRow> = {}): VideoRow {
  return {
    id: "vid-tx",
    project_id: "proj",
    video_url: "https://example.test/clip.mp4",
    storage_key: "videos/vid-tx.mp4",
    duration_s: 30,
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

const fakeAudio = {
  path: "/tmp/audio.mp3",
  bytes: 4096,
  container: "mp3" as const,
  dispose: async () => {},
};

const whisperPayload = {
  text: "hello world",
  language: "english",
  duration_s: 1.2,
  segments: [
    { id: 0, start_s: 0, end_s: 1.2, text: "hello world" },
  ],
  words: [
    { word: "hello", start_s: 0, end_s: 0.5 },
    { word: "world", start_s: 0.5, end_s: 1.2 },
  ],
};

describe("transcribe", () => {
  it("returns cached payload without touching ffmpeg or Whisper", async () => {
    const repo = memoryVideosRepo([makeVideo()]);
    const { transcribeRequestHash } = await import("@/lib/intel/request-hash");
    const hash = transcribeRequestHash({
      video_id: "vid-tx",
      storage_key: "videos/vid-tx.mp4",
      language: "auto",
      model: "whisper-1",
    });
    await repo.writeShotMetadataCache(
      "vid-tx",
      hash,
      whisperPayload as unknown as Json,
    );
    const probeAudio = vi.fn();
    const extract = vi.fn();
    const callWhisper = vi.fn();

    const out = await transcribe(
      { video_id: "vid-tx", language: "auto" },
      { repo, probeAudio, extract, callWhisper },
    );
    expect(out.cached).toBe(true);
    expect(out.text).toBe(whisperPayload.text);
    expect(out.words).toHaveLength(2);
    expect(probeAudio).not.toHaveBeenCalled();
    expect(extract).not.toHaveBeenCalled();
    expect(callWhisper).not.toHaveBeenCalled();
  });

  it("runs Whisper on cache miss and caches the result", async () => {
    const repo = memoryVideosRepo([makeVideo()]);
    const writeSpy = vi.spyOn(repo, "writeShotMetadataCache");
    const dispose = vi.fn(async () => {});
    const extract = vi.fn(async () => ({ ...fakeAudio, dispose }));
    const callWhisper = vi.fn(async () => whisperPayload);

    const out = await transcribe(
      { video_id: "vid-tx", language: "auto" },
      {
        repo,
        probeAudio: async () => true,
        extract,
        callWhisper,
      },
    );
    expect(out.cached).toBe(false);
    expect(out.text).toBe("hello world");
    expect(extract).toHaveBeenCalledOnce();
    expect(dispose).toHaveBeenCalledOnce();
    expect(writeSpy).toHaveBeenCalledOnce();
    const [videoId, hash, payload] = writeSpy.mock.calls[0];
    expect(videoId).toBe("vid-tx");
    expect(hash).toMatch(/^[0-9a-f]{32}$/);
    expect((payload as { text: string }).text).toBe("hello world");
  });

  it("passes language through to Whisper when not 'auto'", async () => {
    const repo = memoryVideosRepo([makeVideo()]);
    const callWhisper = vi.fn(async () => whisperPayload);
    await transcribe(
      { video_id: "vid-tx", language: "es" },
      {
        repo,
        probeAudio: async () => true,
        extract: async () => fakeAudio,
        callWhisper,
      },
    );
    expect(callWhisper).toHaveBeenCalledWith(expect.anything(), "es");
  });

  it("drops language when 'auto'", async () => {
    const repo = memoryVideosRepo([makeVideo()]);
    const callWhisper = vi.fn(async () => whisperPayload);
    await transcribe(
      { video_id: "vid-tx", language: "auto" },
      {
        repo,
        probeAudio: async () => true,
        extract: async () => fakeAudio,
        callWhisper,
      },
    );
    expect(callWhisper).toHaveBeenCalledWith(expect.anything(), undefined);
  });

  it("throws no_audio_track before extracting", async () => {
    const repo = memoryVideosRepo([makeVideo()]);
    const extract = vi.fn();
    await expect(() =>
      transcribe(
        { video_id: "vid-tx", language: "auto" },
        {
          repo,
          probeAudio: async () => false,
          extract,
          callWhisper: async () => whisperPayload,
        },
      ),
    ).rejects.toMatchObject({ code: "no_audio_track" });
    expect(extract).not.toHaveBeenCalled();
  });

  it("cleans up the audio temp dir even when Whisper fails", async () => {
    const repo = memoryVideosRepo([makeVideo()]);
    const dispose = vi.fn(async () => {});
    await expect(() =>
      transcribe(
        { video_id: "vid-tx", language: "auto" },
        {
          repo,
          probeAudio: async () => true,
          extract: async () => ({ ...fakeAudio, dispose }),
          callWhisper: async () => {
            throw new IntelError("whisper_api_failed", "boom");
          },
        },
      ),
    ).rejects.toMatchObject({ code: "whisper_api_failed" });
    expect(dispose).toHaveBeenCalledOnce();
  });

  it("raises video_not_found via the repo", async () => {
    const repo = memoryVideosRepo([]);
    await expect(() =>
      transcribe({ video_id: "missing", language: "auto" }, { repo }),
    ).rejects.toMatchObject({ code: "video_not_found" });
  });

  it("validates input via zod", async () => {
    await expect(() => transcribe({}, {})).rejects.toThrow();
  });
});
