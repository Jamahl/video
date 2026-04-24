// Text overlay style presets. Each preset is a partial drawtext spec the
// filter builder assembles; unset fields fall back to defaults in
// drawtext.ts. Colours use the ffmpeg `name@alpha` or `0xRRGGBB@alpha`
// forms so drawtext parses them cleanly.

export type TextOverlayStyleName = "hook" | "cta" | "lower_third" | "minimal";

export type TextOverlayStyle = {
  name: TextOverlayStyleName;
  fontname: string;
  fontsize: number;
  fontcolor: string;
  /** Stroke width in pixels, 0 = no stroke. */
  borderw: number;
  bordercolor: string;
  /** Translucent background box. */
  box: boolean;
  boxcolor: string;
  boxborderw: number;
  /** Extra vertical offset from the named position anchor. */
  extraMarginPx: number;
};

const HOOK: TextOverlayStyle = {
  name: "hook",
  fontname: "Arial",
  fontsize: 80,
  fontcolor: "white",
  borderw: 6,
  bordercolor: "black@1.0",
  box: false,
  boxcolor: "black@0.6",
  boxborderw: 0,
  extraMarginPx: 0,
};

const CTA: TextOverlayStyle = {
  name: "cta",
  fontname: "Arial",
  fontsize: 60,
  fontcolor: "white",
  borderw: 2,
  bordercolor: "black@0.9",
  box: true,
  boxcolor: "black@0.7",
  boxborderw: 24,
  extraMarginPx: 0,
};

const LOWER_THIRD: TextOverlayStyle = {
  name: "lower_third",
  fontname: "Arial",
  fontsize: 44,
  fontcolor: "white",
  borderw: 3,
  bordercolor: "black@0.8",
  box: true,
  boxcolor: "black@0.55",
  boxborderw: 16,
  extraMarginPx: 0,
};

const MINIMAL: TextOverlayStyle = {
  name: "minimal",
  fontname: "Arial",
  fontsize: 36,
  fontcolor: "white",
  borderw: 2,
  bordercolor: "black@0.6",
  box: false,
  boxcolor: "black@0.4",
  boxborderw: 0,
  extraMarginPx: 0,
};

export const TEXT_OVERLAY_STYLES: Record<TextOverlayStyleName, TextOverlayStyle> = {
  hook: HOOK,
  cta: CTA,
  lower_third: LOWER_THIRD,
  minimal: MINIMAL,
};
