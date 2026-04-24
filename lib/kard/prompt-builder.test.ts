import { describe, expect, it } from "vitest";

import {
  buildPipelinePrompts,
  buildRemovePrompt,
  extractExtraDetail,
} from "./prompt-builder";

describe("buildPipelinePrompts", () => {
  it("recolor passes the user instruction through unchanged", () => {
    const out = buildPipelinePrompts({
      mode: "recolor",
      instruction: "make the jacket green, keep the fabric",
      object_description: "the red jacket",
    });
    expect(out.fluxPrompt).toBe("make the jacket green, keep the fabric");
    expect(out.vacePrompt).toBe("make the jacket green, keep the fabric");
    expect(out.verifyPrompt).toBe("make the jacket green, keep the fabric");
  });

  it("swap passes through (KARD-9 keeps pre-remove modes untouched)", () => {
    const out = buildPipelinePrompts({
      mode: "swap",
      instruction: "swap the dog for a wolf",
      object_description: "the golden retriever",
    });
    expect(out.fluxPrompt).toBe("swap the dog for a wolf");
    expect(out.vacePrompt).toBe("swap the dog for a wolf");
  });

  it("insert rewrites Flux + VACE prompts with placement + preservation", () => {
    const out = buildPipelinePrompts({
      mode: "insert",
      instruction: "a t-rex behind the tree",
      object_description: "the empty space behind the tree",
    });
    expect(out.fluxPrompt).toMatch(/Insert a t-rex behind the tree/);
    expect(out.fluxPrompt).toMatch(/Place it at the masked region/);
    expect(out.fluxPrompt).toMatch(/outside the mask exactly as in the source/);
    expect(out.vacePrompt).toBe(out.fluxPrompt);
    expect(out.verifyPrompt).toBe("a t-rex behind the tree");
  });

  it("replace_background rewrites Flux + VACE prompts with subject-preservation", () => {
    const out = buildPipelinePrompts({
      mode: "replace_background",
      instruction: "replace the background with a beach",
      object_description: "everything except the subject",
    });
    expect(out.fluxPrompt).toMatch(/replace the background with a beach/);
    expect(out.fluxPrompt).toMatch(/outside the mask is the subject/);
    expect(out.fluxPrompt).toMatch(/pixel-identical/);
    expect(out.vacePrompt).toBe(out.fluxPrompt);
    expect(out.verifyPrompt).toBe("replace the background with a beach");
  });

  it("remove rewrites Flux + VACE prompts with an inpaint directive", () => {
    const out = buildPipelinePrompts({
      mode: "remove",
      instruction: "remove the coffee cup from the table",
      object_description: "the white coffee cup",
    });
    expect(out.fluxPrompt).toMatch(/remove the white coffee cup/i);
    expect(out.fluxPrompt).toMatch(/inpaint/i);
    expect(out.fluxPrompt).toMatch(/outside the mask/i);
    expect(out.vacePrompt).toBe(out.fluxPrompt);
  });

  it("remove always preserves the user's instruction for the verifier", () => {
    const out = buildPipelinePrompts({
      mode: "remove",
      instruction: "remove the coffee cup from the table",
      object_description: "the white coffee cup",
    });
    expect(out.verifyPrompt).toBe("remove the coffee cup from the table");
  });

  it("remove carries user-supplied tail context into the rewritten prompt", () => {
    const out = buildPipelinePrompts({
      mode: "remove",
      instruction: "delete the exit sign above the door",
      object_description: "the exit sign",
    });
    // Object name first, then user tail.
    expect(out.fluxPrompt).toMatch(/remove the exit sign/i);
    expect(out.fluxPrompt.toLowerCase()).toContain("above the door");
  });

  it("remove drops redundant tails when the user says just 'remove X'", () => {
    const out = buildPipelinePrompts({
      mode: "remove",
      instruction: "remove the exit sign",
      object_description: "the exit sign",
    });
    expect(out.fluxPrompt).toMatch(/remove the exit sign/i);
    expect(out.fluxPrompt).toMatch(/inpaint/i);
  });

  it("remove trims whitespace around instruction + object_description", () => {
    const out = buildPipelinePrompts({
      mode: "remove",
      instruction: "  remove the cup  ",
      object_description: "   the white cup  ",
    });
    expect(out.fluxPrompt).toMatch(/^Remove the white cup\./);
  });
});

describe("buildRemovePrompt", () => {
  it("contains the four required directives", () => {
    const p = buildRemovePrompt("remove the cup", "the white cup");
    // 1. name the target
    expect(p).toMatch(/Remove the white cup/);
    // 2. inpaint directive
    expect(p).toMatch(/inpaint/i);
    // 3. lighting / texture / perspective
    expect(p).toMatch(/lighting.*texture.*perspective/i);
    // 4. background-preservation guarantee
    expect(p).toMatch(/outside the mask exactly as in the source/i);
  });
});

describe("extractExtraDetail", () => {
  it("returns '' when the object_description is the entire instruction", () => {
    expect(extractExtraDetail("the cup", "the cup")).toBe("");
  });

  it("returns '' when the object_description does not appear", () => {
    expect(extractExtraDetail("delete the sign", "the exit sign")).toBe("");
  });

  it("returns the preposition tail when the instruction adds context", () => {
    expect(
      extractExtraDetail(
        "delete the exit sign above the door",
        "the exit sign",
      ),
    ).toMatch(/Above the door\.$/);
  });

  it("capitalises the first letter and appends a period", () => {
    expect(
      extractExtraDetail("remove the cup from the table", "the cup"),
    ).toBe("From the table.");
  });

  it("ignores trailing punctuation-only tails", () => {
    expect(extractExtraDetail("remove the cup.", "the cup")).toBe("");
  });

  it("ignores leading conjunctions", () => {
    expect(
      extractExtraDetail("remove the cup, and the plate", "the cup"),
    ).toBe("");
  });
});
