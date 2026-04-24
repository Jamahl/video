// DET handler registration. Imported as a side-effect module by
// lib/tools/handlers.ts so the dispatcher's stubs are overridden with
// real DET implementations on server boot.
//
// Add one line per shipped handler — every tool left out falls back to
// the "handler_not_implemented" stub ORC registered.

import { registerHandler } from "@/lib/tools/dispatch";
import { trimHandler } from "./trim";
import { changeSpeedHandler } from "./change-speed";
import { concatHandler } from "./concat";
import { splitHandler } from "./split";
import { addCaptionsHandler } from "./add-captions";
import { addTextOverlayHandler } from "./add-text-overlay";
import { addMusicHandler } from "./add-music";
import { addSfxHandler } from "./add-sfx";
import { colorGradeHandler } from "./color-grade";
import { changeAspectRatioHandler } from "./change-aspect-ratio";
import { exportVideoHandler } from "./export-video";

let registered = false;

export function registerDetHandlers(force = false): void {
  if (registered && !force) return;
  registered = true;

  registerHandler("trim", { class: "deterministic", run: trimHandler });
  registerHandler("change_speed", { class: "deterministic", run: changeSpeedHandler });
  registerHandler("concat", { class: "deterministic", run: concatHandler });
  registerHandler("split", { class: "deterministic", run: splitHandler });
  registerHandler("add_captions", { class: "deterministic", run: addCaptionsHandler });
  registerHandler("add_text_overlay", { class: "deterministic", run: addTextOverlayHandler });
  registerHandler("add_music", { class: "deterministic", run: addMusicHandler });
  registerHandler("add_sfx", { class: "deterministic", run: addSfxHandler });
  registerHandler("color_grade", { class: "deterministic", run: colorGradeHandler });
  registerHandler("change_aspect_ratio", {
    class: "deterministic",
    run: changeAspectRatioHandler,
  });
  registerHandler("export_video", { class: "deterministic", run: exportVideoHandler });
}
