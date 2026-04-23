import { describe, expect, it, vi } from "vitest";

import {
  SCENE_REASONING_JSON_SCHEMA,
  SCENE_REASONING_MODEL,
  SceneReasoningError,
  runSceneReasoning,
  sceneReasoningPrompt,
  sceneReasoningSchema,
} from "./scene-reasoning";

function validOutput() {
  return {
    camera: { motion: "pan", angle: "eye" },
    lighting: {
      key_direction: "upper-right",
      color_temp_k: 5400,
      hardness: "soft",
      shadow_offset_px: [40, 10],
    },
    recommended_placement: {
      x_pct: 30,
      y_pct: 65,
      depth_order: "mid-foreground",
      scale_relative_to_frame: 0.4,
    },
  };
}

function fakeClient(content: string, onCall?: (req: unknown) => void) {
  return {
    chat: {
      completions: {
        create: vi.fn(async (req: unknown) => {
          onCall?.(req);
          return {
            choices: [{ message: { content } }],
          };
        }),
      },
    },
  };
}

describe("SCENE_REASONING_JSON_SCHEMA", () => {
  it("matches the PRD §5 output shape and is strict-mode compliant", () => {
    expect(SCENE_REASONING_JSON_SCHEMA.type).toBe("object");
    expect(SCENE_REASONING_JSON_SCHEMA.additionalProperties).toBe(false);
    expect(SCENE_REASONING_JSON_SCHEMA.required).toEqual([
      "camera",
      "lighting",
      "recommended_placement",
    ]);

    // OpenAI strict mode requires `additionalProperties: false` everywhere and
    // every property in `required`.
    function walk(node: unknown): void {
      if (!node || typeof node !== "object") return;
      const n = node as Record<string, unknown>;
      if (n.type === "object") {
        expect(n.additionalProperties).toBe(false);
        const props = Object.keys((n.properties ?? {}) as object);
        expect(n.required).toEqual(props);
      }
      for (const v of Object.values(n)) walk(v);
    }
    walk(SCENE_REASONING_JSON_SCHEMA);
  });

  it("tuple field uses prefixItems + items:false so strict mode accepts it", () => {
    const tup =
      SCENE_REASONING_JSON_SCHEMA.properties.lighting.properties.shadow_offset_px;
    expect(tup.prefixItems).toHaveLength(2);
    expect(tup.items).toBe(false);
    expect(tup.minItems).toBe(2);
    expect(tup.maxItems).toBe(2);
  });
});

describe("sceneReasoningSchema (zod runtime guard)", () => {
  it("accepts the PRD example output", () => {
    expect(sceneReasoningSchema.parse(validOutput())).toBeTruthy();
  });

  it("rejects out-of-range color temperature", () => {
    const v = validOutput();
    v.lighting.color_temp_k = 500;
    expect(() => sceneReasoningSchema.parse(v)).toThrow();
  });

  it("rejects unknown enum values", () => {
    const v = validOutput() as unknown as Record<string, Record<string, unknown>>;
    v.camera.motion = "spinning";
    expect(() => sceneReasoningSchema.parse(v)).toThrow();
  });

  it("rejects a 3-long shadow offset tuple", () => {
    const v = validOutput();
    (v.lighting.shadow_offset_px as unknown as number[]).push(0);
    expect(() => sceneReasoningSchema.parse(v)).toThrow();
  });
});

describe("sceneReasoningPrompt", () => {
  it("instructs neutral center placement when no object is proposed", () => {
    const prompt = sceneReasoningPrompt({ n_frames: 4 });
    expect(prompt).toMatch(/No object is proposed/);
    expect(prompt).toMatch(/x_pct=50/);
  });

  it("names the proposed object when one is given", () => {
    const prompt = sceneReasoningPrompt({ n_frames: 4, proposed_object: "t-rex" });
    expect(prompt).toMatch(/place "t-rex"/);
  });
});

describe("runSceneReasoning", () => {
  it("sends the pinned model, json_schema response format, and one image_url per frame", async () => {
    let captured: Record<string, unknown> | undefined;
    const client = fakeClient(JSON.stringify(validOutput()), (req) => {
      captured = req as Record<string, unknown>;
    });
    const res = await runSceneReasoning(
      {
        frameUrls: ["https://f/1.png", "https://f/2.png", "https://f/3.png"],
        proposedObject: "t-rex",
      },
      { client },
    );

    expect(res.reasoning).toEqual(validOutput());
    expect(res.model).toBe(SCENE_REASONING_MODEL);
    const req = captured!;
    expect(req.model).toBe(SCENE_REASONING_MODEL);
    expect(req.response_format).toEqual({
      type: "json_schema",
      json_schema: {
        name: "scene_reasoning",
        strict: true,
        schema: SCENE_REASONING_JSON_SCHEMA,
      },
    });
    const messages = req.messages as Array<{ role: string; content: unknown }>;
    const userMsg = messages[1];
    expect(userMsg.role).toBe("user");
    const parts = userMsg.content as Array<{ type: string; image_url?: unknown }>;
    const images = parts.filter((p) => p.type === "image_url");
    expect(images).toHaveLength(3);
    expect(images[0].image_url).toEqual({
      url: "https://f/1.png",
      detail: "low",
    });
  });

  it("throws SceneReasoningError on empty frame list", async () => {
    const client = fakeClient("{}");
    await expect(
      runSceneReasoning({ frameUrls: [] }, { client }),
    ).rejects.toBeInstanceOf(SceneReasoningError);
  });

  it("wraps OpenAI errors as SceneReasoningError with vision_api_failed code", async () => {
    const client = {
      chat: {
        completions: {
          create: vi.fn().mockRejectedValue(new Error("rate limited")),
        },
      },
    };
    const err = await runSceneReasoning(
      { frameUrls: ["https://f/1.png"] },
      { client },
    ).catch((e) => e);
    expect(err).toBeInstanceOf(SceneReasoningError);
    expect(err.code).toBe("vision_api_failed");
    expect(err.cause).toBeInstanceOf(Error);
  });

  it("throws when OpenAI returns non-JSON", async () => {
    const client = fakeClient("not json at all");
    await expect(
      runSceneReasoning({ frameUrls: ["https://f/1.png"] }, { client }),
    ).rejects.toBeInstanceOf(SceneReasoningError);
  });

  it("throws when OpenAI output fails schema validation", async () => {
    const bad = validOutput() as unknown as Record<string, Record<string, unknown>>;
    bad.lighting.color_temp_k = 50;
    const client = fakeClient(JSON.stringify(bad));
    await expect(
      runSceneReasoning({ frameUrls: ["https://f/1.png"] }, { client }),
    ).rejects.toBeInstanceOf(SceneReasoningError);
  });

  it("throws when OpenAI returns empty content", async () => {
    const client = fakeClient("");
    await expect(
      runSceneReasoning({ frameUrls: ["https://f/1.png"] }, { client }),
    ).rejects.toBeInstanceOf(SceneReasoningError);
  });

  it("validates 10 fixture outputs through the zod schema (SG-2 gate: 10/10 shape)", () => {
    // Synthetic fixtures covering the full enum space. Ships with this test so
    // the schema stays enforceable even before the real fixture bucket is wired.
    const fixtures: Array<ReturnType<typeof validOutput>> = [
      validOutput(),
      {
        ...validOutput(),
        camera: { motion: "static", angle: "low" },
        lighting: {
          key_direction: "upper-left",
          color_temp_k: 3200,
          hardness: "hard",
          shadow_offset_px: [-20, 30],
        },
      },
      {
        ...validOutput(),
        camera: { motion: "dolly", angle: "high" },
        lighting: {
          key_direction: "left",
          color_temp_k: 4200,
          hardness: "soft",
          shadow_offset_px: [60, 0],
        },
      },
      {
        ...validOutput(),
        camera: { motion: "tilt", angle: "eye" },
        lighting: {
          key_direction: "right",
          color_temp_k: 5600,
          hardness: "soft",
          shadow_offset_px: [-40, 20],
        },
      },
      {
        ...validOutput(),
        camera: { motion: "handheld", angle: "eye" },
        lighting: {
          key_direction: "ambient",
          color_temp_k: 6500,
          hardness: "soft",
          shadow_offset_px: [0, 0],
        },
      },
      {
        ...validOutput(),
        camera: { motion: "pan", angle: "low" },
        lighting: {
          key_direction: "upper-center",
          color_temp_k: 7000,
          hardness: "hard",
          shadow_offset_px: [0, 80],
        },
        recommended_placement: {
          x_pct: 0,
          y_pct: 100,
          depth_order: "foreground",
          scale_relative_to_frame: 0,
        },
      },
      {
        ...validOutput(),
        recommended_placement: {
          x_pct: 100,
          y_pct: 0,
          depth_order: "background",
          scale_relative_to_frame: 1,
        },
      },
      {
        ...validOutput(),
        lighting: {
          key_direction: "lower-right",
          color_temp_k: 1500,
          hardness: "soft",
          shadow_offset_px: [12, -12],
        },
      },
      {
        ...validOutput(),
        lighting: {
          key_direction: "lower-left",
          color_temp_k: 12000,
          hardness: "hard",
          shadow_offset_px: [-12, -24],
        },
      },
      {
        ...validOutput(),
        camera: { motion: "unknown", angle: "unknown" },
        lighting: {
          key_direction: "unknown",
          color_temp_k: 5000,
          hardness: "unknown",
          shadow_offset_px: [0, 0],
        },
      },
    ];
    for (const f of fixtures) {
      expect(() => sceneReasoningSchema.parse(f)).not.toThrow();
    }
  });
});
