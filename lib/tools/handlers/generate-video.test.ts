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
import type { HandlerContext } from "@/lib/tools/dispatch";
import type { LongJobMessage } from "@/lib/tools/types";
import type { RunPredictionFn } from "@/lib/tools/providers/replicate-run";

type StageCapture = Pick<LongJobMessage, "stage" | "pct" | "message" | "payload">;

function makeCtx(jobId = "job-1", projectId = "proj-1") {
  const stages: StageCapture[] = [];
  const ctx: HandlerContext = {
    project_id: projectId,
    request_id: "req-1",
    job_id: jobId,
    emitStage: async (stage, opts = {}) => {
      stages.push({ stage, pct: opts.pct, message: opts.message, payload: opts.payload });
    },
  };
  return { stages, ctx };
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

  it("emits queued → generating(pct) → downloading and persists a videos row", async () => {
    const handler = makeGenerateVideoHandler({
      runPrediction: mockRun("https://replicate.delivery/output.mp4"),
      fetch: mockFetch(),
    });
    const { stages, ctx } = makeCtx();

    const result = await handler(
      {
        prompt: "a red fox running through snow, cinematic",
        duration_s: 8,
        aspect_ratio: "9:16",
        model: "wan-2.2",
      },
      ctx,
    );

    expect(stages[0]).toMatchObject({ stage: "queued" });
    const generating = stages.filter((s) => s.stage === "generating");
    expect(generating.length).toBeGreaterThan(0);
    const pcts = generating.map((s) => s.pct ?? 0);
    expect(pcts).toEqual([...pcts].sort((a, b) => a - b));
    expect(stages.some((s) => s.stage === "downloading")).toBe(true);

    expect(insertVideoMock).toHaveBeenCalledOnce();
    expect(insertVideoMock).toHaveBeenCalledWith(
      expect.objectContaining({
        project_id: "proj-1",
        source_type: "generated",
        prompt: "a red fox running through snow, cinematic",
        aspect_ratio: "9:16",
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
    const { ctx } = makeCtx("job-i2v");

    const result = await handler(
      {
        prompt: "turn this photo into a video",
        duration_s: 8,
        aspect_ratio: "9:16",
        model: "wan-2.2",
        reference_image_url: "https://example.com/ref.jpg",
      },
      ctx,
    );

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
    const { ctx } = makeCtx("job-kling");

    // duration_s=7 should snap to 5; aspect 4:5 should fall back to 9:16.
    const result = await handler(
      {
        prompt: "a cinematic cityscape at dusk",
        duration_s: 7,
        aspect_ratio: "4:5",
        model: "kling-2.1",
      },
      ctx,
    );

    expect(capturedVersion).toBe(
      "6a190b5a360fcfd057b6e702f9cdc7352a8e3f08dba0ded31cd1988991bf14a2",
    );
    expect(capturedInput).toMatchObject({
      prompt: "a cinematic cityscape at dusk",
      duration: 5,
      aspect_ratio: "9:16",
    });
    expect(capturedInput).not.toHaveProperty("start_image");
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
    const { ctx } = makeCtx("job-kling-i2v");

    await handler(
      {
        prompt: "animate this portrait",
        duration_s: 10,
        aspect_ratio: "16:9",
        model: "kling-2.1",
        reference_image_url: "https://example.com/portrait.jpg",
      },
      ctx,
    );

    expect(capturedInput).toMatchObject({
      duration: 10,
      aspect_ratio: "16:9",
      start_image: "https://example.com/portrait.jpg",
    });
  });

  it("throws model_unavailable for veo-3 when Vertex credentials are absent", async () => {
    const runSpy = vi.fn();
    const handler = makeGenerateVideoHandler({
      runPrediction: runSpy as unknown as RunPredictionFn,
      fetch: mockFetch(),
      vertexCredsPresent: () => false,
    });
    const { ctx } = makeCtx("job-veo");

    await expect(
      handler(
        {
          prompt: "dramatic drone shot",
          duration_s: 8,
          aspect_ratio: "16:9",
          model: "veo-3",
        },
        ctx,
      ),
    ).rejects.toThrow(/model_unavailable.*veo-3.*Vertex/);

    expect(runSpy).not.toHaveBeenCalled();
    expect(uploadObjectMock).not.toHaveBeenCalled();
    expect(insertVideoMock).not.toHaveBeenCalled();
  });

  it("lets veo-3 proceed to Replicate when Vertex credentials are marked present", async () => {
    let capturedVersion = "";
    const run: RunPredictionFn = async ({ version, onProgress }) => {
      capturedVersion = version;
      await onProgress?.({
        id: "pred-veo",
        status: "succeeded",
        pct: 100,
        logs: null,
        elapsedMs: 2000,
      });
      return {
        id: "pred-veo",
        output: "https://replicate.delivery/veo.mp4",
        status: "succeeded",
        totalMs: 2000,
        metrics: { predict_time: 45 },
      };
    };
    const handler = makeGenerateVideoHandler({
      runPrediction: run,
      fetch: mockFetch(),
      vertexCredsPresent: () => true,
    });
    const { ctx } = makeCtx("job-veo-ok");

    const result = await handler(
      {
        prompt: "dramatic drone shot",
        duration_s: 8,
        aspect_ratio: "16:9",
        model: "veo-3",
      },
      ctx,
    );

    expect(capturedVersion).toBe(
      "368d4063e21ecf73746b8e6d27989837d97ba07b5eca43a4e5488c852e10c2ec",
    );
    // Veo is per_output_second @ $0.40 × 8 s = $3.20.
    expect(result.cogs_usd).toBeCloseTo(3.2, 2);
  });

  it("blocks premium requests that exceed the cost ceiling even with Vertex creds", async () => {
    const handler = makeGenerateVideoHandler({
      runPrediction: mockRun("https://replicate.delivery/veo.mp4"),
      fetch: mockFetch(),
      maxCostUsdPerVideo: 1, // below veo-3 @ 8s
      vertexCredsPresent: () => true,
    });
    const { ctx } = makeCtx("job-cap");

    await expect(
      handler(
        {
          prompt: "dramatic drone shot",
          duration_s: 8,
          aspect_ratio: "16:9",
          model: "veo-3",
        },
        ctx,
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
    const { ctx } = makeCtx("job-rate");

    await expect(
      handler(
        { prompt: "foo", duration_s: 5, aspect_ratio: "9:16", model: "wan-2.2" },
        ctx,
      ),
    ).rejects.toThrow(/replicate_rate_limit/);
  });
});
