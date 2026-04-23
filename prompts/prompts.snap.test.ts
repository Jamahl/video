// ORC-5 — snapshot tests for every prompt factory in prompts/.
//
// Each test renders the prompt with representative context and compares to a
// checked-in snapshot (see prompts/__snapshots__/). Change the snapshot
// intentionally:
//   - run `pnpm vitest -u prompts/prompts.snap.test.ts` to regenerate, OR
//   - delete the .snap file and rerun.
//
// PRD sources: §E.1 (system), §E.3.1–§E.3.5 (sub-agents).

import { describe, expect, it } from "vitest";

import { systemPrompt } from "./system";
import { intentStructurerPrompt } from "./intent-structurer";
import { visionDescriberPrompt } from "./vision-describer";
import { visionVerifierPrompt } from "./vision-verifier";
import { bestOfNJudgePrompt } from "./best-of-n-judge";
import { clarifierPrompt } from "./clarifier";

describe("system prompt (§E.1)", () => {
  it("renders with an active video context", () => {
    const out = systemPrompt({
      video_url: "supabase://videos/abc123.mp4",
      duration_s: 12,
      aspect_ratio: "9:16",
      n_shots: 3,
      describe_video_output:
        "A woman in a red jacket walking through Tokyo at night, neon signs visible.",
      n_versions: 2,
    });
    expect(out).toMatchSnapshot();
  });

  it("renders with a fresh/empty project (no video loaded)", () => {
    const out = systemPrompt({
      video_url: "(no video)",
      duration_s: 0,
      aspect_ratio: "9:16",
      n_shots: 0,
      describe_video_output: "(no description yet)",
      n_versions: 0,
    });
    expect(out).toMatchSnapshot();
  });
});

describe("intent-structurer prompt (§E.3.1)", () => {
  it("renders without a reference image", () => {
    const out = intentStructurerPrompt({
      instruction: "make the jacket green, keep the fabric",
      object_description: "the red jacket on the woman",
    });
    expect(out).toMatchSnapshot();
  });

  it("renders with a reference image URL", () => {
    const out = intentStructurerPrompt({
      instruction: "swap for this leather jacket",
      object_description: "the red jacket on the woman",
      reference_image_url: "https://example.com/ref/leather.jpg",
    });
    expect(out).toMatchSnapshot();
  });
});

describe("vision-describer prompt (§E.3.2)", () => {
  it("renders for a single-shot clip", () => {
    const out = visionDescriberPrompt({ n_keyframes: 4, multi_shot: false });
    expect(out).toMatchSnapshot();
  });

  it("renders for a multi-shot clip (adds per-shot section)", () => {
    const out = visionDescriberPrompt({ n_keyframes: 8, multi_shot: true });
    expect(out).toMatchSnapshot();
  });
});

describe("vision-verifier prompt (§E.3.3)", () => {
  it("renders without a mask preview", () => {
    const out = visionVerifierPrompt({
      instruction: "make the jacket green, keep the pattern",
    });
    expect(out).toMatchSnapshot();
  });

  it("renders with a mask preview URL", () => {
    const out = visionVerifierPrompt({
      instruction: "insert a t-rex behind the tree",
      mask_preview_url: "supabase://masks/mask-abc.png",
    });
    expect(out).toMatchSnapshot();
  });
});

describe("best-of-n-judge prompt (§E.3.4)", () => {
  it("renders the two-candidate comparison prompt", () => {
    const out = bestOfNJudgePrompt({
      instruction: "recolor the car to candy-apple red",
    });
    expect(out).toMatchSnapshot();
  });
});

describe("clarifier prompt (§E.3.5)", () => {
  it("renders a full context with user message, summary, and detected ambiguity", () => {
    const out = clarifierPrompt({
      user_message: "make the cup green",
      describe_video_summary:
        "Desk with a coffee cup, a red plastic cup in her hand, and a mug in the background.",
      ambiguity_reason:
        "Multiple cups are visible; object_description does not disambiguate.",
    });
    expect(out).toMatchSnapshot();
  });
});
