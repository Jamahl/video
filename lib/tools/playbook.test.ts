import { describe, expect, it } from "vitest";

import {
  errorStem,
  isRetryable,
  lookupPlaybook,
  renderPlaybook,
  PLAYBOOK_STEMS,
} from "./playbook";

// Every PRD §E.5 error_mode must have a playbook entry.
const PRD_E5_ERROR_MODES = [
  "object_not_found",
  "low_confidence_mask",
  "verification_failed_after_retry",
  "model_cold_start_timeout",
  "replicate_rate_limit",
  "content_policy_block",
  "no_audio_track",
  "codec_unsupported",
];

// Every error_modes[] value declared in lib/tools/schemas.ts must resolve to
// an entry (via exact match or fallback). We assert that specific known-good
// stems have explicit entries, not the fallback.
const SCHEMA_REGISTERED_MODES = [
  // intelligence
  "video_not_found",
  "vision_api_failed",
  "sam2_api_failed",
  "whisper_api_failed",
  "depth_api_failed", // no dedicated entry — should fall back (tested below)
  // generation
  "model_cold_start_timeout",
  "replicate_rate_limit",
  "content_policy_block",
  // edit_region
  "mask_failed",
  "scene_graph_failed",
  "keyframe_edit_failed",
  "vace_failed",
  "verification_failed_after_retry",
  // restyle
  "aleph_api_failed",
  "verification_failed",
  // deterministic
  "codec_unsupported",
  "tracking_failed",
];

describe("playbook", () => {
  it("covers every PRD §E.5 row", () => {
    for (const mode of PRD_E5_ERROR_MODES) {
      expect(PLAYBOOK_STEMS).toContain(mode);
    }
  });

  it("has explicit entries for most schemas.ts error_modes[] values", () => {
    // Everything except depth_api_failed should be present verbatim.
    for (const mode of SCHEMA_REGISTERED_MODES.filter((m) => m !== "depth_api_failed")) {
      expect(PLAYBOOK_STEMS).toContain(mode);
    }
  });

  it("every entry short-circuits fluff: template is terse and ends in a sentence", () => {
    for (const stem of PLAYBOOK_STEMS) {
      const entry = lookupPlaybook(stem);
      expect(entry.template.length).toBeLessThan(200);
      expect(/[.?]$/.test(entry.template.trim())).toBe(true);
    }
  });

  it("errorStem strips the context suffix", () => {
    expect(errorStem("object_not_found")).toBe("object_not_found");
    expect(errorStem("object_not_found:red jacket")).toBe("object_not_found");
    expect(errorStem("invalid_args:video_id,end_s")).toBe("invalid_args");
  });

  it("renderPlaybook fills {var} placeholders and leaves unknowns intact", () => {
    const entry = lookupPlaybook("object_not_found");
    expect(renderPlaybook(entry, { object: "red jacket" })).toContain("'red jacket'");
    // Unknown placeholder survives untouched.
    expect(renderPlaybook({ template: "{foo}" })).toBe("{foo}");
  });

  it("isRetryable is false for known user/contract errors", () => {
    expect(isRetryable("object_not_found")).toBe(false);
    expect(isRetryable("replicate_rate_limit")).toBe(false);
    expect(isRetryable("content_policy_block")).toBe(false);
    expect(isRetryable("codec_unsupported")).toBe(false);
    expect(isRetryable("no_audio_track")).toBe(false);
    expect(isRetryable("invalid_args:foo")).toBe(false);
    expect(isRetryable("silent_stage_violation:hello")).toBe(false);
    expect(isRetryable("handler_not_implemented:describe_video")).toBe(false);
  });

  it("isRetryable is true for transient upstream failures", () => {
    expect(isRetryable("sam2_api_failed")).toBe(true);
    expect(isRetryable("vision_api_failed")).toBe(true);
    expect(isRetryable("mask_failed")).toBe(true);
    expect(isRetryable("vace_failed")).toBe(true);
    expect(isRetryable("model_cold_start_timeout")).toBe(true);
  });

  it("falls back to a generic template with {error_message} placeholder", () => {
    const entry = lookupPlaybook("depth_api_failed");
    expect(entry.template).toContain("{error_message}");
    expect(isRetryable("totally_novel_error")).toBe(true); // fallback has no no_retry
  });
});
