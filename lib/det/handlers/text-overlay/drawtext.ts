// drawtext filter builder for DET-7.
//
// drawtext is the one ffmpeg filter that both renders text and lets us wire
// timeline expressions onto `alpha`, `x`, and `y` — which is how we animate
// in (fade / slide_up / pop) and out of the overlay window.
//
// Usage contract:
//   - Text is written to `textfile=` so we never escape shell-special chars.
//   - Filter args live inside a `-vf "<...>"` argument. Inside that string
//     commas separate filter args, so every comma that belongs to an
//     expression (e.g. `if(t,a,b)`) is backslash-escaped.

import type { TextOverlayStyle } from "./styles";

export type Position =
  | "top"
  | "center"
  | "bottom"
  | { x: number | string; y: number | string };

export type Animation = "fade" | "slide_up" | "pop";

export type DrawTextSpec = {
  textfile: string;
  style: TextOverlayStyle;
  position: Position;
  start_s: number;
  end_s: number;
  animation: Animation;
};

const FADE_S = 0.3; // in/out tween length for fade + pop
const SLIDE_S = 0.35; // slide distance traversed at intro
const SLIDE_OFFSET_PX = 80;

export function buildDrawText(spec: DrawTextSpec): string {
  const { style, position, start_s, end_s, animation } = spec;
  if (end_s <= start_s) {
    throw new Error(`drawtext: end_s (${end_s}) must be greater than start_s (${start_s})`);
  }

  const xExpr = xExpression(position);
  const yExpr = yExpression(position, style, start_s, animation);
  const alphaExpr = alphaExpression(start_s, end_s, animation);

  const args: Array<[string, string]> = [
    ["textfile", spec.textfile],
    ["fontfile", ""], // left blank — fontconfig resolves `font` instead
    ["font", style.fontname],
    ["fontsize", String(style.fontsize)],
    ["fontcolor", style.fontcolor],
    ["borderw", String(style.borderw)],
    ["bordercolor", style.bordercolor],
    ["x", xExpr],
    ["y", yExpr],
    ["alpha", alphaExpr],
    ["enable", `between(t,${fmt(start_s)},${fmt(end_s)})`],
  ];
  if (style.box) {
    args.push(
      ["box", "1"],
      ["boxcolor", style.boxcolor],
      ["boxborderw", String(style.boxborderw)],
    );
  }

  const rendered = args
    .filter(([, v]) => v.length > 0)
    .map(([k, v]) => `${k}=${quoteArgValue(v)}`)
    .join(":");
  return `drawtext=${rendered}`;
}

// --- expressions -----------------------------------------------------------

function xExpression(position: Position): string {
  if (typeof position === "object") {
    return String(position.x);
  }
  // Named positions all center horizontally. text_w is drawtext-internal.
  return "(w-text_w)/2";
}

function yExpression(
  position: Position,
  style: TextOverlayStyle,
  start_s: number,
  animation: Animation,
): string {
  const base = baseYExpression(position, style);
  if (animation !== "slide_up") return base;
  // Slide-up intro: y starts SLIDE_OFFSET_PX below the resting position and
  // eases upward over SLIDE_S seconds. After that window y = base.
  const s = fmt(start_s);
  return `if(lt(t\\,${s}+${fmt(SLIDE_S)})\\,((${base})+${SLIDE_OFFSET_PX}*(1-(t-${s})/${fmt(SLIDE_S)}))\\,(${base}))`;
}

function baseYExpression(position: Position, style: TextOverlayStyle): string {
  if (typeof position === "object") {
    return String(position.y);
  }
  const margin = style.extraMarginPx;
  switch (position) {
    case "top":
      return `h*0.08+${margin}`;
    case "center":
      return `(h-text_h)/2+${margin}`;
    case "bottom":
      return `h*0.88-text_h-${margin}`;
  }
}

function alphaExpression(start_s: number, end_s: number, animation: Animation): string {
  const s = fmt(start_s);
  const e = fmt(end_s);
  const f = fmt(FADE_S);
  switch (animation) {
    case "fade":
      // Linear fade in, full alpha, linear fade out.
      return `if(lt(t\\,${s}+${f})\\,(t-${s})/${f}\\,if(gt(t\\,${e}-${f})\\,(${e}-t)/${f}\\,1))`;
    case "slide_up":
      // Hold alpha=1 over the visible window; motion is the animation.
      return "1";
    case "pop":
      // Quadratic ease-in at start (snap-to-visible), linear ease-out.
      return `if(lt(t\\,${s}+${f})\\,pow((t-${s})/${f}\\,0.5)\\,if(gt(t\\,${e}-${f})\\,(${e}-t)/${f}\\,1))`;
  }
}

// --- escaping --------------------------------------------------------------

/**
 * Escape a drawtext arg value for inclusion in a `-vf "<filter_chain>"`
 * string. Commas inside expressions would otherwise be parsed as filter
 * arg separators. Colons terminate the filter's k=v list. Backslashes do
 * not require doubling inside double-quoted arg strings passed to ffmpeg
 * via argv (spawn bypasses the shell).
 */
export function quoteArgValue(v: string): string {
  // If the value already contains backslash-escapes (from expressions we
  // built), keep them. Otherwise escape raw `:` and `,`.
  if (v.includes("\\")) return v;
  return v.replace(/([,:])/g, "\\$1");
}

function fmt(n: number): string {
  // Up to 4 decimal places, trimmed. Avoids "1e-7" scientific notation
  // inside expressions where ffmpeg's parser chokes on it.
  return Number.parseFloat(n.toFixed(4)).toString();
}
