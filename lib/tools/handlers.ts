// Default handler registrations for every tool in the frozen registry.
//
// Two registries:
//   HANDLERS       — user-facing, called by /api/chat via dispatchTool.
//                    Intelligence/deterministic tools run inline here.
//                    Generation/kard_editing tools point at a Trigger.dev
//                    wrapper (lib/tools/long-invoke.ts) that enqueues the
//                    long-job task in trigger/long-job.ts.
//   LONG_HANDLERS  — per-tool implementations executed *inside* the long-job
//                    Trigger.dev task. GEN/KARD/RST tracks replace the stubs
//                    via registerLongHandler() as their real impl lands.
//
// This file makes sure every PRD tool is registered in both registries so
// /api/chat never returns "no_handler_registered" and the Trigger task never
// returns "no_long_handler_registered".

import { TOOLS, type ToolName } from "@/lib/tools/schemas";
import {
  registerHandler,
  registerLongHandler,
  type HandlerContext,
  type HandlerEntry,
  type HandlerFn,
  type LongToolHandler,
} from "@/lib/tools/dispatch";
import { makeTriggerHandlerEntry } from "@/lib/tools/long-invoke";
import { maskObjectHandler } from "@/lib/tools/handlers/mask-object";
import type { ToolClass } from "@/lib/tools/types";
import { generateVideoLongHandler } from "@/lib/tools/handlers/generate-video";
import { registerDetHandlers } from "@/lib/det/handlers/register";
import { editRegionLongHandler } from "@/lib/kard/edit-region";
import { describeVideo } from "@/lib/tools/describe-video";
import { sceneDetect } from "@/lib/tools/scene-detect";
import { transcribe } from "@/lib/tools/transcribe";

// ----- Sensible first stage per tool so jobs.stage_logs_json records the
//       pipeline shape even while real handlers are still being built.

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

// ----- Inline stubs for sync tools (intelligence + deterministic). Throw
//       handler_not_implemented AFTER emitting one stage so the silent-stage
//       contract is still exercised during tests.

function makeInlineStub(name: ToolName, klass: ToolClass): HandlerEntry {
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

// ----- Long-handler stubs (run inside the Trigger.dev long-job task).
//       Same shape as the inline stub but the dispatcher-side wrapper points
//       at `long-job`, not at this function directly.

function makeLongStub(name: ToolName): LongToolHandler {
  return {
    name,
    run: async (_args, ctx) => {
      const firstStage = FIRST_STAGE[name] ?? "generating";
      await ctx.emitStage(firstStage, {
        message: `${name} long-handler not implemented — awaiting ${trackFor(
          TOOLS[name].class,
        )} track`,
      });
      throw new Error(`long_handler_not_implemented:${name}`);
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
      return "GEN";
    case "kard_editing":
      return "KARD/RST";
  }
}

const LONG_CLASSES = new Set<ToolClass>(["generation", "kard_editing"]);

// ----- Public entry point ----------------------------------------------------

let registered = false;

export function registerDefaultHandlers(force = false): void {
  if (registered && !force) return;
  registered = true;

  registerHandler("hello", { class: "deterministic", run: helloHandler });

  for (const name of Object.keys(TOOLS) as ToolName[]) {
    const klass = TOOLS[name].class;
    if (LONG_CLASSES.has(klass)) {
      // User-facing handler → trigger the long-job task. The wrapper emits
      // `stage: "queued"` so the silent-stage rule is satisfied.
      registerHandler(name, makeTriggerHandlerEntry(name, klass));
      // Long-handler registry → the actual impl the task runs. Stubbed here
      // until GEN/KARD/RST ship real implementations.
      registerLongHandler(makeLongStub(name));
    } else {
      registerHandler(name, makeInlineStub(name, klass));
    }
  }

  // GEN track real implementations — replace the generation-class stubs.
  registerLongHandler(generateVideoLongHandler);
  // KARD-7: edit_region long-handler runs the full KARD pipeline inside
  // the long-job task. User-facing handler stays the trigger wrapper.
  registerLongHandler(editRegionLongHandler);
  // Real MASK-4 handler overrides the mask_object stub once the module is loaded.
  registerHandler("mask_object", {
    class: TOOLS.mask_object.class,
    run: maskObjectHandler,
  });
  // INTEL track real implementations — replace the intelligence-class stubs.
  registerHandler("describe_video", {
    class: TOOLS.describe_video.class,
    run: async (args, ctx) => {
      await ctx.emitStage("running");
      return describeVideo(args);
    },
  });
  registerHandler("scene_detect", {
    class: TOOLS.scene_detect.class,
    run: async (args, ctx) => {
      await ctx.emitStage("running");
      return sceneDetect(args);
    },
  });
  registerHandler("transcribe", {
    class: TOOLS.transcribe.class,
    run: async (args, ctx) => {
      await ctx.emitStage("transcribing");
      return transcribe(args);
    },
  });
}

// Eagerly register on module import so any server entry point (API route,
// Trigger.dev task, script) that touches the dispatcher gets the full set.
registerDefaultHandlers();
// Per-track overrides. Registered after the default stubs so real
// implementations replace them. Tracks add one line here as each ships.
registerDetHandlers();
