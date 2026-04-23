// Default handler registrations for every tool in the frozen registry.
//
// Each class is wired to a stub the specialist tracks (DET/INTEL/GEN/KARD/MASK)
// will replace via registerHandler() as their real implementations land. The
// important contract this file enforces today:
//
//   - every PRD tool is registered, so /api/chat never returns "no_handler_registered"
//   - each handler calls emitStage() at least once (silent stages banned)
//   - sync handlers (intelligence + deterministic) fail loudly with
//     handler_not_implemented so stub output can't ship into KARD inputs
//   - long-job handlers (generation + kard_editing) fail loudly until ORC-4
//     provides the Trigger.dev task that fulfills LongToolHandler

import { TOOLS, type ToolName } from "@/lib/tools/schemas";
import {
  registerHandler,
  type HandlerContext,
  type HandlerEntry,
  type HandlerFn,
} from "@/lib/tools/dispatch";
import { maskObjectHandler } from "@/lib/tools/handlers/mask-object";
import type { ToolClass } from "@/lib/tools/types";

// ----- Stage suggestions per tool (used for the default first emitStage) -----
//
// When a tool has no real handler yet we still write a sensible stage name to
// jobs.stage_logs_json so the FE sees the pipeline shape from day one.

const FIRST_STAGE: Partial<Record<ToolName, string>> = {
  describe_video: "running",
  scene_detect: "running",
  transcribe: "transcribing",
  mask_object: "masking",
  extract_scene_graph: "scene_graph",
  verify_edit: "verifying",
  generate_video: "queued",
  edit_region: "masking",
  restyle: "generating",
  trim: "running",
  change_speed: "running",
  concat: "running",
  split: "running",
  add_captions: "transcribing",
  add_text_overlay: "running",
  add_music: "running",
  add_sfx: "running",
  color_grade: "running",
  change_aspect_ratio: "running",
  export_video: "running",
};

// ----- hello (internal smoke handler, keeps /api/chat round-trip working) ----

const helloHandler: HandlerFn = async (args, ctx: HandlerContext) => {
  await ctx.emitStage("running", { message: "hello stub dispatched" });
  const echo = typeof args === "object" && args !== null ? args : { args };
  return { echo, ts: new Date().toISOString() };
};

// ----- Stubs for every real tool. Throw handler_not_implemented AFTER emitting
//       one stage so the silent-stage contract is still exercised during tests.

function makeNotImplementedStub(
  name: ToolName,
  klass: ToolClass,
): HandlerEntry {
  return {
    class: klass,
    run: async (_args, ctx) => {
      const firstStage = FIRST_STAGE[name] ?? "running";
      await ctx.emitStage(firstStage, {
        message: `${name} handler not implemented — awaiting ${trackFor(klass)} track`,
      });
      throw new Error(`handler_not_implemented:${name}`);
    },
  };
}

function trackFor(klass: ToolClass): string {
  switch (klass) {
    case "intelligence":
      return "INTEL/MASK";
    case "deterministic":
      return "DET";
    case "generation":
      return "GEN + ORC-4";
    case "kard_editing":
      return "KARD/RST + ORC-4";
  }
}

// ----- Public entry point ----------------------------------------------------

let registered = false;

export function registerDefaultHandlers(force = false): void {
  if (registered && !force) return;
  registered = true;

  registerHandler("hello", { class: "deterministic", run: helloHandler });

  for (const name of Object.keys(TOOLS) as ToolName[]) {
    const klass = TOOLS[name].class;
    registerHandler(name, makeNotImplementedStub(name, klass));
  }

  // Real MASK-4 handler overrides the mask_object stub once the module is loaded.
  registerHandler("mask_object", {
    class: TOOLS.mask_object.class,
    run: maskObjectHandler,
  });
}

// Eagerly register on module import so any server entry point (API route,
// Trigger.dev task, script) that touches the dispatcher gets the full set.
registerDefaultHandlers();
