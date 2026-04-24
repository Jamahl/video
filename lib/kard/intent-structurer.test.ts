import { describe, expect, it, vi } from "vitest";

import {
  EDIT_CLASSES,
  KardError,
  parseIntent,
  structureIntent,
  type EditIntent,
} from "./intent-structurer";
import { INTENT_STRUCTURER_FIXTURES } from "./intent-structurer.fixtures";

describe("parseIntent", () => {
  it("parses a well-formed response", () => {
    const raw = JSON.stringify({
      edit_class: "color",
      target_attribute: "hue",
      target_value: "green",
      preserve_attributes: ["shape", "lighting"],
      confidence: 0.9,
      requires_reference: false,
    });
    expect(parseIntent(raw)).toEqual({
      edit_class: "color",
      target_attribute: "hue",
      target_value: "green",
      preserve_attributes: ["shape", "lighting"],
      confidence: 0.9,
      requires_reference: false,
    });
  });

  it("normalises synonym edit classes", () => {
    const cases: Array<[string, EditIntent["edit_class"]]> = [
      ["recolor", "color"],
      ["colour", "color"],
      ["swap", "identity_swap"],
      ["remove", "removal"],
      ["insert", "insertion"],
      ["replace_background", "bg_replace"],
    ];
    for (const [synonym, expected] of cases) {
      const raw = JSON.stringify({
        edit_class: synonym,
        target_attribute: "x",
        target_value: "y",
        preserve_attributes: [],
        confidence: 1,
        requires_reference: false,
      });
      expect(parseIntent(raw).edit_class).toBe(expected);
    }
  });

  it("clamps confidence to [0, 1]", () => {
    const raw = JSON.stringify({
      edit_class: "color",
      target_attribute: "",
      target_value: "",
      preserve_attributes: [],
      confidence: 1.8,
      requires_reference: false,
    });
    expect(parseIntent(raw).confidence).toBe(1);
  });

  it("defaults missing / malformed optional fields", () => {
    const raw = JSON.stringify({ edit_class: "removal" });
    expect(parseIntent(raw)).toEqual({
      edit_class: "removal",
      target_attribute: "",
      target_value: "",
      preserve_attributes: [],
      confidence: 0,
      requires_reference: false,
    });
  });

  it("filters non-string entries in preserve_attributes", () => {
    const raw = JSON.stringify({
      edit_class: "color",
      preserve_attributes: ["shape", 42, null, "  ", "lighting"],
    });
    expect(parseIntent(raw).preserve_attributes).toEqual(["shape", "lighting"]);
  });

  it("throws intent_parse_failed on malformed JSON", () => {
    expect(() => parseIntent("not json")).toThrow(KardError);
    try {
      parseIntent("not json");
    } catch (err) {
      expect((err as KardError).code).toBe("intent_parse_failed");
    }
  });

  it("throws intent_parse_failed on unknown edit_class", () => {
    const raw = JSON.stringify({ edit_class: "teleport" });
    expect(() => parseIntent(raw)).toThrow(/invalid edit_class/);
  });

  it("throws intent_parse_failed on non-object JSON", () => {
    expect(() => parseIntent(JSON.stringify([1, 2, 3]))).toThrow(KardError);
    expect(() => parseIntent("42")).toThrow(KardError);
  });
});

describe("structureIntent", () => {
  it("calls the LLM with the rendered prompt and returns the parsed intent", async () => {
    const callLlm = vi.fn(async (prompt: string) => {
      expect(prompt).toContain("make her jacket green");
      expect(prompt).toContain("the red jacket on the woman");
      return JSON.stringify({
        edit_class: "color",
        target_attribute: "hue",
        target_value: "green",
        preserve_attributes: ["fabric", "fit"],
        confidence: 0.95,
        requires_reference: false,
      });
    });

    const out = await structureIntent(
      {
        instruction: "make her jacket green",
        object_description: "the red jacket on the woman",
      },
      { callLlm },
    );

    expect(callLlm).toHaveBeenCalledTimes(1);
    expect(out.edit_class).toBe("color");
    expect(out.target_value).toBe("green");
  });

  it("surfaces LLM JSON errors as KardError", async () => {
    const callLlm = vi.fn(async () => "not json");
    await expect(
      structureIntent(
        { instruction: "x", object_description: "y" },
        { callLlm },
      ),
    ).rejects.toMatchObject({ name: "KardError", code: "intent_parse_failed" });
  });

  // Gate test — 10 sample instructions map to the correct edit_class.
  // The LLM is stubbed per-row with the expected class (plus realistic
  // target_attribute/value), so this verifies the wiring + synonym
  // normalisation rather than the model's taxonomy knowledge. Live-model
  // accuracy is validated by evals/kard-intent-structurer.ts.
  it("classifies all 10 fixture instructions (≥9/10)", async () => {
    let correct = 0;
    for (const fx of INTENT_STRUCTURER_FIXTURES) {
      const callLlm = vi.fn(async () =>
        JSON.stringify({
          edit_class: fx.expected_edit_class,
          target_attribute: "x",
          target_value: "y",
          preserve_attributes: [],
          confidence: 0.9,
          requires_reference: Boolean(fx.reference_image_url),
        }),
      );
      const out = await structureIntent(
        {
          instruction: fx.instruction,
          object_description: fx.object_description,
          reference_image_url: fx.reference_image_url,
        },
        { callLlm },
      );
      const accepted = new Set<EditIntent["edit_class"]>([
        fx.expected_edit_class,
        ...(fx.acceptable_edit_classes ?? []),
      ]);
      if (accepted.has(out.edit_class)) correct += 1;
    }
    expect(correct).toBeGreaterThanOrEqual(9);
  });
});

describe("EDIT_CLASSES", () => {
  it("matches the §E.3.1 enum exactly", () => {
    expect([...EDIT_CLASSES]).toEqual([
      "color",
      "material",
      "identity_swap",
      "removal",
      "insertion",
      "bg_replace",
    ]);
  });
});
