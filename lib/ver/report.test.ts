import { describe, it, expect } from "vitest";
import { renderReport } from "./report";
import type { ScoreBatchResult } from "@/lib/ver/quality-scorer";

function batch(overrides: Partial<ScoreBatchResult> = {}): ScoreBatchResult {
  return {
    items: [],
    pass_count: 0,
    fail_count: 0,
    error_count: 0,
    pass_rate: 0,
    mean_score: 0,
    total_latency_ms: 0,
    ...overrides,
  };
}

describe("renderReport", () => {
  it("writes header fields, pass rate, and empty-table placeholder", () => {
    const md = renderReport({
      generated_at: "2026-04-23T00:00:00Z",
      batch: batch(),
      min_pass_rate: 0.8,
    });
    expect(md).toContain("# VER eval report");
    expect(md).toContain("Generated: `2026-04-23T00:00:00Z`");
    expect(md).toContain("Items: 0");
    expect(md).toContain("Pass rate: 0.0%");
    expect(md).toContain("Min pass rate: 80.0%  →  **FAIL**");
    expect(md).toContain("_no fixtures supplied_");
  });

  it("renders a PASS verdict when pass_rate ≥ min_pass_rate", () => {
    const md = renderReport({
      generated_at: "2026-04-23T00:00:00Z",
      batch: batch({ pass_rate: 0.9, pass_count: 9, fail_count: 1, mean_score: 4.3 }),
      min_pass_rate: 0.8,
    });
    expect(md).toContain("**PASS**");
    expect(md).toContain("Pass rate: 90.0%");
    expect(md).toContain("Mean GPT score: 4.30 / 5");
  });

  it("renders per-clip rows with SSIM/diff when extras are supplied", () => {
    const md = renderReport({
      generated_at: "2026-04-23T00:00:00Z",
      batch: batch({
        pass_count: 1,
        fail_count: 1,
        pass_rate: 0.5,
        mean_score: 3.5,
        items: [
          {
            ok: true,
            input: { video_id: "v1", edit_description: "red jacket", label: "jacket recolor" },
            parent_video_id: "p1",
            result: { verdict: "pass", score: 5, notes: "looks clean" },
            latency_ms: 1200,
          },
          {
            ok: false,
            input: { video_id: "v2", edit_description: "insert t-rex" },
            parent_video_id: null,
            error: "vision_api_failed: rate limit",
            latency_ms: 80,
          },
        ],
      }),
      clip_extras: {
        v1: {
          frame_diff: {
            frames: [{ t_s: 1, diff_score: 0.12, ssim: 0.91 }],
            mean_ssim: 0.91,
            mean_diff: 0.12,
          },
        },
      },
    });
    expect(md).toContain("jacket recolor");
    expect(md).toContain("| pass | 5 | 0.9100 | 0.1200 |");
    expect(md).toContain("v2");
    expect(md).toContain("ERROR");
    expect(md).toContain("vision_api_failed: rate limit");
    expect(md).toContain("Mean SSIM (across 1 clips): 0.9100");
  });

  it("escapes markdown pipes in labels and notes", () => {
    const md = renderReport({
      generated_at: "2026-04-23T00:00:00Z",
      batch: batch({
        pass_count: 1,
        pass_rate: 1,
        mean_score: 5,
        items: [
          {
            ok: true,
            input: { video_id: "v1", edit_description: "x", label: "weird|label" },
            parent_video_id: "p1",
            result: { verdict: "pass", score: 5, notes: "note|with|pipe" },
            latency_ms: 10,
          },
        ],
      }),
    });
    expect(md).toContain("weird\\|label");
    expect(md).toContain("note\\|with\\|pipe");
  });
});
