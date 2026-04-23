import { beforeEach, describe, expect, it, vi } from "vitest";

const insertVideoMock = vi.fn();
const uploadObjectMock = vi.fn();
const getSignedUrlMock = vi.fn();

vi.mock("@/lib/repo/videos", () => ({
  insertVideo: (args: unknown) => insertVideoMock(args),
}));

vi.mock("@/lib/storage", () => ({
  uploadObject: (...args: unknown[]) => uploadObjectMock(...args),
  getSignedUrl: (...args: unknown[]) => getSignedUrlMock(...args),
}));

import { makeGenerateVideoHandler } from "./generate-video";
import type { LongToolContext } from "@/lib/tools/handler-types";
import type { LongJobMessage } from "@/lib/tools/types";
import type { RunPredictionFn } from "@/lib/tools/providers/replicate-run";

function captureEmit() {
  const events: LongJobMessage[] = [];
  const emit: LongToolContext["emit"] = async (msg) => {
    events.push({ job_id: "job-1", tool_name: "generate_video", ...msg });
  };
  return { events, emit };
}

function mockFetch(bytes = new Uint8Array([0, 1, 2, 3])) {
  return vi.fn(async () =>
    new Response(bytes, {
      status: 200,
      headers: { "content-type": "video/mp4" },
    }),
  ) as unknown as typeof fetch;
}

function mockRun(
  output: unknown,
  progressTicks: number[] = [10, 45, 90],
  metrics: Record<string, unknown> = { predict_time: 42 },
): RunPredictionFn {
  return async ({ onProgress }) => {
    for (const pct of progressTicks) {
      await onProgress?.({
        id: "pred-1",
        status: pct < 100 ? "processing" : "succeeded",
        pct,
        logs: null,
        elapsedMs: pct * 1000,
      });
    }
    await onProgress?.({
      id: "pred-1",
      status: "succeeded",
      pct: 100,
      logs: null,
      elapsedMs: 95_000,
    });
    return {
      id: "pred-1",
      output,
      status: "succeeded",
      totalMs: 95_000,
      metrics,
    };
  };
}

describe("generate_video handler", () => {
  beforeEach(() => {
    insertVideoMock.mockReset();
    uploadObjectMock.mockReset();
    getSignedUrlMock.mockReset();

    uploadObjectMock.mockImplementation(async (bucket: string, path: string) => ({
      bucket,
      path,
      fullPath: `${bucket}/${path}`,
      supabaseUri: `supabase://${bucket}/${path}`,
      storageKey: `${bucket}/${path}`,
    }));
    getSignedUrlMock.mockResolvedValue("https://supa/signed/clip.mp4");
    insertVideoMock.mockResolvedValue({
      id: "vid-1",
      project_id: "proj-1",
      source_type: "generated",
      storage_key: "videos/generated/job-1/abc.mp4",
      video_url: "https://supa/signed/clip.mp4",
      thumb_url: null,
    });
  });

  it("streams queued → generating(pct) → downloading → completed and persists a videos row", async () => {
    const handler = makeGenerateVideoHandler({
      runPrediction: mockRun("https://replicate.delivery/output.mp4"),
      fetch: mockFetch(),
    });
    const { events, emit } = captureEmit();

    const result = await handler(
      {
        prompt: "a red fox running through snow, cinematic",
        duration_s: 8,
        aspect_ratio: "9:16",
        model: "wan-2.2",
      },
      { job_id: "job-1", project_id: "proj-1", tool_name: "generate_video", emit },
    );

    const stages = events.map((e) => ({ event: e.event, stage: e.stage, pct: e.pct }));
    expect(stages[0]).toMatchObject({ event: "started" });
    expect(stages[1]).toMatchObject({ event: "stage", stage: "queued" });
    const generating = stages.filter((s) => s.stage === "generating");
    expect(generating.length).toBeGreaterThan(0);
    // Monotonic progress.
    const pcts = generating.map((s) => s.pct ?? 0);
    expect(pcts).toEqual([...pcts].sort((a, b) => a - b));
    expect(stages.some((s) => s.stage === "downloading")).toBe(true);
    expect(stages.at(-1)).toMatchObject({ event: "completed", pct: 100 });

    expect(insertVideoMock).toHaveBeenCalledOnce();
    expect(insertVideoMock).toHaveBeenCalledWith(
      expect.objectContaining({
        project_id: "proj-1",
        source_type: "generated",
        prompt: "a red fox running through snow, cinematic",
        aspect_ratio: "9:16",
        duration_s: 8,
      }),
    );

    expect(uploadObjectMock).toHaveBeenCalledOnce();
    const [bucket, objectPath, payload, opts] = uploadObjectMock.mock.calls[0];
    expect(bucket).toBe("videos");
    expect(objectPath).toMatch(/^generated\/job-1\//);
    expect(payload).toBeInstanceOf(Uint8Array);
    expect(opts).toMatchObject({ contentType: "video/mp4" });
    expect(getSignedUrlMock).toHaveBeenCalledWith("videos", objectPath);

    expect(result).toMatchObject({
      video_id: "vid-1",
      video_url: "https://supa/signed/clip.mp4",
      model: "wan-2.2",
      replicate_prediction_id: "pred-1",
    });
    expect(result.cogs_usd).toBeGreaterThan(0);
  });

  it("routes to Wan i2v when reference_image_url is provided", async () => {
    let capturedVersion = "";
    const run: RunPredictionFn = async ({ version, onProgress }) => {
      capturedVersion = version;
      await onProgress?.({
        id: "pred-i2v",
        status: "succeeded",
        pct: 100,
        logs: null,
        elapsedMs: 1000,
      });
      return {
        id: "pred-i2v",
        output: "https://replicate.delivery/i2v.mp4",
        status: "succeeded",
        totalMs: 1000,
        metrics: { predict_time: 40 },
      };
    };

    const handler = makeGenerateVideoHandler({ runPrediction: run, fetch: mockFetch() });
    const { emit } = captureEmit();

    const result = await handler(
      {
        prompt: "turn this photo into a video",
        duration_s: 8,
        aspect_ratio: "9:16",
        model: "wan-2.2",
        reference_image_url: "https://example.com/ref.jpg",
      },
      { job_id: "job-i2v", project_id: "proj-1", tool_name: "generate_video", emit },
    );

    // i2v version pin (wan-video/wan-2.2-i2v-fast)
    expect(capturedVersion).toBe(
      "4eaf2b01d3bf70d8a2e00b219efeb7cb415855ad18b7dacdc4cae664a73a6eea",
    );
    expect(result.video_id).toBe("vid-1");
  });

  it("routes to Kling v2.1 Master (T2V) and snaps duration + aspect to legal values", async () => {
    let capturedVersion = "";
    let capturedInput: Record<string, unknown> | null = null;
    const run: RunPredictionFn = async ({ version, input, onProgress }) => {
      capturedVersion = version;
      capturedInput = input;
      await onProgress?.({
        id: "pred-kling",
        status: "succeeded",
        pct: 100,
        logs: null,
        elapsedMs: 1000,
      });
      return {
        id: "pred-kling",
        output: "https://replicate.delivery/kling.mp4",
        status: "succeeded",
        totalMs: 1000,
        metrics: { predict_time: 60 },
      };
    };

    const handler = makeGenerateVideoHandler({ runPrediction: run, fetch: mockFetch() });
    const { emit } = captureEmit();

    // duration_s=7 should snap to 5; aspect 4:5 should fall back to 9:16.
    const result = await handler(
      {
        prompt: "a cinematic cityscape at dusk",
        duration_s: 7,
        aspect_ratio: "4:5",
        model: "kling-2.1",
      },
      { job_id: "job-kling", project_id: "proj-1", tool_name: "generate_video", emit },
    );

    expect(capturedVersion).toBe(
      "6a190b5a360fcfd057b6e702f9cdc7352a8e3f08dba0ded31cd1988991bf14a2",
    );
    expect(capturedInput).toMatchObject({
      prompt: "a cinematic cityscape at dusk",
      duration: 5,
      aspect_ratio: "9:16",
    });
    // No start_image key should be present when no reference image is supplied.
    expect(capturedInput).not.toHaveProperty("start_image");
    // Kling is output-second billing: $0.28/s × 5 s = $1.40.
    expect(result.cogs_usd).toBeCloseTo(1.4, 2);
    expect(result.model).toBe("kling-2.1");
  });

  it("routes Kling duration_s >= 8 up to 10 and forwards reference_image as start_image", async () => {
    let capturedInput: Record<string, unknown> | null = null;
    const run: RunPredictionFn = async ({ input, onProgress }) => {
      capturedInput = input;
      await onProgress?.({
        id: "pred-kling-i2v",
        status: "succeeded",
        pct: 100,
        logs: null,
        elapsedMs: 500,
      });
      return {
        id: "pred-kling-i2v",
        output: "https://replicate.delivery/kling-i2v.mp4",
        status: "succeeded",
        totalMs: 500,
        metrics: { predict_time: 30 },
      };
    };

    const handler = makeGenerateVideoHandler({ runPrediction: run, fetch: mockFetch() });
    const { emit } = captureEmit();

    await handler(
      {
        prompt: "animate this portrait",
        duration_s: 10,
        aspect_ratio: "16:9",
        model: "kling-2.1",
        reference_image_url: "https://example.com/portrait.jpg",
      },
      { job_id: "job-kling-i2v", project_id: "proj-1", tool_name: "generate_video", emit },
    );

    expect(capturedInput).toMatchObject({
      duration: 10,
      aspect_ratio: "16:9",
      start_image: "https://example.com/portrait.jpg",
    });
  });

  it("blocks premium requests that exceed the cost ceiling", async () => {
    const handler = makeGenerateVideoHandler({
      runPrediction: mockRun("https://replicate.delivery/veo.mp4"),
      fetch: mockFetch(),
      maxCostUsdPerVideo: 1, // below veo-3-fast @ 8s
    });
    const { emit } = captureEmit();

    await expect(
      handler(
        {
          prompt: "dramatic drone shot",
          duration_s: 8,
          aspect_ratio: "16:9",
          model: "veo-3",
        },
        { job_id: "j", project_id: "p", tool_name: "generate_video", emit },
      ),
    ).rejects.toThrow(/cost_guard_exceeded/);
  });

  it("classifies rate-limit replicate errors", async () => {
    const { ReplicateRunError } = await import(
      "@/lib/tools/providers/replicate-run"
    );
    const run: RunPredictionFn = async () => {
      throw new ReplicateRunError("HTTP 429 rate limit", "failed", "pred-rate");
    };
    const handler = makeGenerateVideoHandler({ runPrediction: run, fetch: mockFetch() });
    const { emit } = captureEmit();

    await expect(
      handler(
        { prompt: "foo", duration_s: 5, aspect_ratio: "9:16", model: "wan-2.2" },
        { job_id: "j", project_id: "p", tool_name: "generate_video", emit },
      ),
    ).rejects.toThrow(/replicate_rate_limit/);
  });
});
