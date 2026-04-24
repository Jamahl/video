// Caption style presets. Each preset maps to a V4+ ASS Style line and an
// optional inline override prepended to every caption line. Colors follow
// the ASS `&H00AABBGGRR` convention (alpha-blue-green-red).

export type CaptionStyleName =
  | "bold_yellow"
  | "subtle_white"
  | "karaoke"
  | "tiktok";

export type CaptionPosition = "top" | "center" | "bottom";

export type CaptionStyle = {
  /** Name written to the Style: line; cited by every Dialogue line. */
  name: string;
  fontname: string;
  fontsize: number;
  /** &H00AABBGGRR */
  primaryColour: string;
  /** Karaoke "unsung" colour. Ignored by non-karaoke renderers. */
  secondaryColour: string;
  outlineColour: string;
  backColour: string;
  bold: 0 | -1;
  outline: number;
  shadow: number;
  marginV: number;
  /** Whether the renderer should inject `{\kN}` tags per word. */
  karaoke: boolean;
};

const BOLD_YELLOW: CaptionStyle = {
  name: "bold_yellow",
  fontname: "Arial",
  fontsize: 72,
  primaryColour: "&H0000FFFF", // yellow
  secondaryColour: "&H00FFFFFF",
  outlineColour: "&H00000000",
  backColour: "&H80000000",
  bold: -1,
  outline: 4,
  shadow: 2,
  marginV: 90,
  karaoke: false,
};

const SUBTLE_WHITE: CaptionStyle = {
  name: "subtle_white",
  fontname: "Helvetica",
  fontsize: 42,
  primaryColour: "&H00FFFFFF",
  secondaryColour: "&H00EEEEEE",
  outlineColour: "&H00000000",
  backColour: "&H00000000",
  bold: 0,
  outline: 2,
  shadow: 1,
  marginV: 60,
  karaoke: false,
};

const KARAOKE: CaptionStyle = {
  name: "karaoke",
  fontname: "Arial",
  fontsize: 64,
  // Primary = highlighted (sung), Secondary = pre-highlight (unsung).
  primaryColour: "&H0000FFFF",
  secondaryColour: "&H00FFFFFF",
  outlineColour: "&H00000000",
  backColour: "&H00000000",
  bold: -1,
  outline: 3,
  shadow: 1,
  marginV: 90,
  karaoke: true,
};

const TIKTOK: CaptionStyle = {
  name: "tiktok",
  fontname: "Arial",
  fontsize: 68,
  primaryColour: "&H00FFFFFF",
  secondaryColour: "&H00FFFFFF",
  outlineColour: "&H00000000",
  backColour: "&H80000000",
  bold: -1,
  outline: 5,
  shadow: 3,
  marginV: 180,
  karaoke: false,
};

export const CAPTION_STYLES: Record<CaptionStyleName, CaptionStyle> = {
  bold_yellow: BOLD_YELLOW,
  subtle_white: SUBTLE_WHITE,
  karaoke: KARAOKE,
  tiktok: TIKTOK,
};

/** ASS numpad Alignment value for a top/center/bottom request. */
export function alignmentFor(position: CaptionPosition): number {
  switch (position) {
    case "top":
      return 8;
    case "center":
      return 5;
    case "bottom":
      return 2;
  }
}
