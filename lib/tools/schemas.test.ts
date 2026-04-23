import { describe, expect, it } from "vitest";
import { TOOLS, TOOL_NAMES, toOpenAIToolSchemas } from "./schemas";

// Frozen contract check — every PRD §E.2 tool must be present.
const PRD_TOOL_NAMES = [
  "describe_video",
  "scene_detect",
  "transcribe",
  "mask_object",
  "extract_scene_graph",
  "verify_edit",
  "generate_video",
  "edit_region",
  "restyle",
  "trim",
  "change_speed",
  "concat",
  "split",
  "add_captions",
  "add_text_overlay",
  "add_music",
  "add_sfx",
  "color_grade",
  "change_aspect_ratio",
  "export_video",
];

describe("tool registry", () => {
  it("contains every PRD §E.2 tool name", () => {
    for (const name of PRD_TOOL_NAMES) {
      expect(TOOL_NAMES).toContain(name);
    }
  });

  it("each tool has a class, latency, description and input schema", () => {
    for (const name of TOOL_NAMES) {
      const t = TOOLS[name];
      expect(t.class).toMatch(/^(intelligence|deterministic|generation|kard_editing)$/);
      expect(t.latency).toBeTruthy();
      expect(t.description.length).toBeGreaterThan(10);
      expect(t.input).toBeDefined();
    }
  });

  it("renders as OpenAI tool-use function schemas", () => {
    const schemas = toOpenAIToolSchemas();
    expect(schemas.length).toBe(TOOL_NAMES.length);
    for (const s of schemas) {
      expect(s.type).toBe("function");
      expect(s.function.name).toBeTruthy();
      expect(s.function.parameters).toBeDefined();
      expect((s.function.parameters as { type?: string }).type).toBe("object");
    }
  });
});
