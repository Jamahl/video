import { beforeEach, describe, expect, it, vi } from "vitest";

// Mock correctMask BEFORE importing the route. vi.mock is hoisted, so the
// factory can't reference outer locals — keep the class inside it.
const correctMaskMock = vi.fn();
vi.mock("@/lib/mask/correct", () => {
  class FakeMaskCorrectError extends Error {
    constructor(
      public code: string,
      message: string,
    ) {
      super(message);
      this.name = "MaskCorrectError";
    }
  }
  return {
    correctMask: (...args: unknown[]) => correctMaskMock(...args),
    MaskCorrectError: FakeMaskCorrectError,
  };
});

import { POST } from "./route";
import { MaskCorrectError } from "@/lib/mask/correct";

function makeReq(body: unknown): Request {
  return new Request("http://local/api/mask/correct", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

describe("POST /api/mask/correct", () => {
  beforeEach(() => {
    correctMaskMock.mockReset();
  });

  it("returns 400 for invalid JSON", async () => {
    const req = new Request("http://local/api/mask/correct", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "not-json",
    });
    const res = await POST(req as unknown as Parameters<typeof POST>[0]);
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe("invalid_input");
  });

  it("returns 400 for out-of-range x_pct", async () => {
    const req = makeReq({
      video_id: "v1",
      x_pct: 150,
      y_pct: 50,
      frame_t: 0,
    });
    const res = await POST(req as unknown as Parameters<typeof POST>[0]);
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe("invalid_input");
    expect(correctMaskMock).not.toHaveBeenCalled();
  });

  it("returns the handler output on success", async () => {
    const output = {
      mask_id: "m-1",
      mask_url: "https://signed/m.mp4",
      quality_score: 0.9,
      coverage_frames: 0,
      sam2_selection_url: "https://cdn/sam2.webm",
      matte_source_url: "https://cdn/rvm.mp4",
      storage_key: "masks/v1/point_h/matte.mp4",
      prompt_hash: "h",
      click_px: { x: 10, y: 20 },
      frame_size: { width: 100, height: 200 },
    };
    correctMaskMock.mockResolvedValue(output);

    const req = makeReq({
      video_id: "v1",
      x_pct: 10,
      y_pct: 10,
      frame_t: 0,
    });
    const res = await POST(req as unknown as Parameters<typeof POST>[0]);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(output);
    expect(correctMaskMock).toHaveBeenCalledWith(
      expect.objectContaining({
        video_id: "v1",
        x_pct: 10,
        y_pct: 10,
        frame_t: 0,
      }),
    );
  });

  it("maps MaskCorrectError code → status", async () => {
    correctMaskMock.mockRejectedValue(
      new (MaskCorrectError as unknown as new (code: string, message: string) => Error)("video_not_found", "no such video"),
    );
    const res = await POST(
      makeReq({
        video_id: "v1",
        x_pct: 10,
        y_pct: 10,
        frame_t: 0,
      }) as unknown as Parameters<typeof POST>[0],
    );
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.error).toBe("video_not_found");
  });

  it("maps low_confidence_mask → 422", async () => {
    correctMaskMock.mockRejectedValue(
      new (MaskCorrectError as unknown as new (code: string, message: string) => Error)("low_confidence_mask", "tiny matte"),
    );
    const res = await POST(
      makeReq({
        video_id: "v1",
        x_pct: 10,
        y_pct: 10,
        frame_t: 0,
      }) as unknown as Parameters<typeof POST>[0],
    );
    expect(res.status).toBe(422);
  });

  it("maps sam2_api_failed → 502", async () => {
    correctMaskMock.mockRejectedValue(
      new (MaskCorrectError as unknown as new (code: string, message: string) => Error)("sam2_api_failed", "down"),
    );
    const res = await POST(
      makeReq({
        video_id: "v1",
        x_pct: 10,
        y_pct: 10,
        frame_t: 0,
      }) as unknown as Parameters<typeof POST>[0],
    );
    expect(res.status).toBe(502);
  });

  it("returns 500 for unexpected errors", async () => {
    correctMaskMock.mockRejectedValue(new Error("boom"));
    const res = await POST(
      makeReq({
        video_id: "v1",
        x_pct: 10,
        y_pct: 10,
        frame_t: 0,
      }) as unknown as Parameters<typeof POST>[0],
    );
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body.error).toBe("internal_error");
  });
});
