import { describe, expect, it, vi } from "vitest";

import {
  CSV_COLUMNS,
  renderCsv,
  runEvalSet,
  summarize,
  type EvalClipResult,
  type EvalToolOutcome,
} from "./runner";
import { evalManifestSchema, type EditClass, type EvalClipFixture, type EvalManifest } from "./types";

function makeClip(
  n: number,
  overrides: Partial<EvalClipFixture> = {},
): EvalClipFixture {
  const edit_class: EditClass = overrides.edit_class ?? "recolor";
  const padded = String(n).padStart(3, "0");
  const uuidTail = padded.padStart(12, "0"); // 12 hex digits for the final UUID group
  return {
    clip_id: `${edit_class}-${padded}`,
    source_video_id: `00000000-0000-4000-8000-${uuidTail}`,
    edit_class,
    object_description: "red jacket",
    instruction: "recolor the jacket green",
    preserve_region_description: "face, background",
    quality_score_threshold: 0.8,
    ...overrides,
  };
}

function makeManifest(
  edit_class: EditClass,
  clips: EvalClipFixture[],
): EvalManifest {
  return evalManifestSchema.parse({ edit_class, clips });
}

function outcome(over: Partial<EvalToolOutcome> = {}): EvalToolOutcome {
  return {
    ok: true,
    job_id: "job-1",
    verify_score: 4,
    retried: false,
    latency_ms: 1200,
    cogs_usd: 0.42,
    error: null,
    ...over,
  };
}

describe("runEvalSet — eval dispatch loop", () => {
  it("runs every clip through the injected dispatcher and records progress", async () => {
    const manifest = makeManifest("recolor", [1, 2, 3].map((n) => makeClip(n)));
    const dispatch = vi.fn(async ({ clip }) =>
      outcome({ job_id: `job-${clip.clip_id}` }),
    );
    const progress: Array<[string, number, number]> = [];
    const results = await runEvalSet(manifest, "fixtures/eval/recolor.json", {
      toolName: "edit_region",
      editClass: "recolor",
      dispatch,
      onProgress: (r, i, total) => progress.push([r.clip_id, i, total]),
    });
    expect(dispatch).toHaveBeenCalledTimes(3);
    expect(results.map((r) => r.clip_id)).toEqual([
      "recolor-001",
      "recolor-002",
      "recolor-003",
    ]);
    expect(results.every((r) => r.ok)).toBe(true);
    expect(results[0].job_id).toBe("job-recolor-001");
    expect(results[0].manifest_ref).toBe("fixtures/eval/recolor.json");
    expect(progress).toEqual([
      ["recolor-001", 0, 3],
      ["recolor-002", 1, 3],
      ["recolor-003", 2, 3],
    ]);
  });

  it("respects --limit by slicing the manifest", async () => {
    const manifest = makeManifest(
      "recolor",
      [1, 2, 3, 4, 5].map((n) => makeClip(n)),
    );
    const dispatch = vi.fn(async () => outcome());
    const results = await runEvalSet(manifest, "f.json", {
      toolName: "edit_region",
      editClass: "recolor",
      limit: 2,
      dispatch,
    });
    expect(results).toHaveLength(2);
    expect(dispatch).toHaveBeenCalledTimes(2);
  });

  it("surfaces tool failures as ok=false with error + null verify_score", async () => {
    const manifest = makeManifest("recolor", [makeClip(1)]);
    const dispatch = vi.fn(async () =>
      outcome({
        ok: false,
        verify_score: null,
        latency_ms: 0,
        cogs_usd: null,
        error: "replicate_rate_limit",
      }),
    );
    const [result] = await runEvalSet(manifest, "f.json", {
      toolName: "edit_region",
      editClass: "recolor",
      dispatch,
    });
    expect(result.ok).toBe(false);
    expect(result.verify_score).toBeNull();
    expect(result.error).toBe("replicate_rate_limit");
  });

  it("rejects a manifest whose edit_class mismatches the requested class", async () => {
    const manifest = makeManifest("recolor", [makeClip(1)]);
    await expect(
      runEvalSet(manifest, "f.json", {
        toolName: "edit_region",
        editClass: "remove",
        dispatch: vi.fn(),
      }),
    ).rejects.toThrow(/edit_class/);
  });
});

describe("renderCsv — RFC 4180 compliance", () => {
  it("writes the header in the frozen column order", () => {
    const csv = renderCsv([]);
    expect(csv.split("\n")[0]).toBe(CSV_COLUMNS.join(","));
  });

  it("serializes results one row per clip", () => {
    const results: EvalClipResult[] = [
      {
        clip_id: "recolor-001",
        edit_class: "recolor",
        tool_name: "edit_region",
        manifest_ref: "fixtures/eval/recolor.json",
        ok: true,
        verify_score: 4,
        retried: false,
        latency_ms: 1200,
        cogs_usd: 0.42,
        job_id: "job-abc",
        error: null,
      },
      {
        clip_id: "recolor-002",
        edit_class: "recolor",
        tool_name: "edit_region",
        manifest_ref: "fixtures/eval/recolor.json",
        ok: false,
        verify_score: null,
        retried: true,
        latency_ms: 5300,
        cogs_usd: null,
        job_id: null,
        error: 'replicate rate limit, "try later"',
      },
    ];
    const csv = renderCsv(results);
    const lines = csv.trim().split("\n");
    expect(lines).toHaveLength(3);
    expect(lines[1]).toBe(
      "recolor-001,recolor,edit_region,fixtures/eval/recolor.json,true,4,false,1200,0.42,job-abc,",
    );
    // Row 2 quotes the embedded double-quote + comma per RFC 4180.
    expect(lines[2]).toBe(
      'recolor-002,recolor,edit_region,fixtures/eval/recolor.json,false,,true,5300,,,"replicate rate limit, ""try later"""',
    );
  });

  it("quotes cells that contain a newline", () => {
    const csv = renderCsv([
      {
        clip_id: "recolor-001",
        edit_class: "recolor",
        tool_name: "edit_region",
        manifest_ref: "m",
        ok: false,
        verify_score: null,
        retried: false,
        latency_ms: 0,
        cogs_usd: null,
        job_id: null,
        error: "line1\nline2",
      },
    ]);
    expect(csv).toMatch(/"line1\nline2"/);
  });
});

describe("summarize", () => {
  it("counts passed / first-attempt / post-retry and averages latency + cogs", () => {
    const results: EvalClipResult[] = [
      mkResult({ ok: true, verify_score: 5, retried: false, latency_ms: 1000, cogs_usd: 0.1 }),
      mkResult({ ok: true, verify_score: 4, retried: true, latency_ms: 2000, cogs_usd: 0.3 }),
      mkResult({ ok: false, verify_score: 2, retried: true, latency_ms: 3000, cogs_usd: 0.5 }),
      mkResult({ ok: true, verify_score: null, retried: false, latency_ms: 1500, cogs_usd: null }),
    ];
    const s = summarize(results);
    expect(s.total).toBe(4);
    expect(s.passed).toBe(3);
    expect(s.first_attempt_pass).toBe(2); // ok && !retried
    expect(s.post_retry_pass).toBe(3); // all passes
    expect(s.mean_verify_score).toBeCloseTo((5 + 4 + 2) / 3, 5);
    expect(s.mean_latency_ms).toBeCloseTo((1000 + 2000 + 3000 + 1500) / 4, 5);
    expect(s.total_cogs_usd).toBeCloseTo(0.1 + 0.3 + 0.5, 5);
  });

  it("returns mean_verify_score=null when every run lacked a score", () => {
    const s = summarize([mkResult({ verify_score: null }), mkResult({ verify_score: null })]);
    expect(s.mean_verify_score).toBeNull();
  });
});

function mkResult(over: Partial<EvalClipResult> = {}): EvalClipResult {
  return {
    clip_id: "recolor-001",
    edit_class: "recolor",
    tool_name: "edit_region",
    manifest_ref: "m",
    ok: true,
    verify_score: 4,
    retried: false,
    latency_ms: 1000,
    cogs_usd: 0.1,
    job_id: "j",
    error: null,
    ...over,
  };
}
