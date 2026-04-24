// DET-9: procedural .cube 3D-LUT generator.
//
// We bake LUTs in memory rather than shipping files so that every DET host
// has the same grade without a seeding step. 17³ = 4913 samples per preset
// is enough to cover every intermediate tone after ffmpeg's trilinear
// interpolation (`lut3d` default), and each .cube string lands under 100 kB.
//
// Each preset implements a `(r,g,b) → (r',g',b')` transform; the renderer
// walks the 17³ grid, evaluates the transform, and emits the standard
// Adobe/Resolve .cube header + sample list.

export const LUT_PRESETS = [
  "warm",
  "teal_orange",
  "film",
  "mute",
  "high_contrast",
  "noir",
] as const;
export type LutPreset = (typeof LUT_PRESETS)[number];

export const LUT_3D_SIZE = 17;

type RGB = [number, number, number];
type Transform = (r: number, g: number, b: number) => RGB;

const TRANSFORMS: Record<LutPreset, Transform> = {
  warm: (r, g, b) => [
    clamp(r * 1.08 + 0.03),
    clamp(g * 1.02 + 0.01),
    clamp(b * 0.92 - 0.02),
  ],
  teal_orange: (r, g, b) => {
    // Teal in shadows, orange in highlights — the canonical Hollywood look.
    const l = luma(r, g, b);
    const shadow = 1 - smoothstep(0, 0.5, l);
    const highlight = smoothstep(0.5, 1, l);
    return [
      clamp(r + highlight * 0.08 - shadow * 0.04),
      clamp(g + shadow * 0.04 + highlight * 0.02),
      clamp(b + shadow * 0.08 - highlight * 0.04),
    ];
  },
  film: (r, g, b) => {
    // Gentle S-curve contrast + slight warm bias + mild desat.
    const l = luma(r, g, b);
    const s = (v: number) => mix(v, smoothstep(0, 1, v), 0.6);
    const sr = clamp(s(r) + 0.02);
    const sg = clamp(s(g));
    const sb = clamp(s(b) - 0.01);
    return [clamp(mix(sr, l, 0.12)), clamp(mix(sg, l, 0.12)), clamp(mix(sb, l, 0.12))];
  },
  mute: (r, g, b) => {
    // 50% mix with luma — classic "lifestyle" muted look.
    const l = luma(r, g, b);
    return [clamp(mix(r, l, 0.5)), clamp(mix(g, l, 0.5)), clamp(mix(b, l, 0.5))];
  },
  high_contrast: (r, g, b) => {
    // Strong S-curve per channel.
    const curve = (v: number) => mix(v, smoothstep(0, 1, v), 1.0);
    return [clamp(curve(r)), clamp(curve(g)), clamp(curve(b))];
  },
  noir: (r, g, b) => {
    // Full desat + strong contrast — black & white.
    const l = luma(r, g, b);
    const graded = clamp(mix(l, smoothstep(0, 1, l), 1.0));
    return [graded, graded, graded];
  },
};

/** Render a complete .cube file for a preset. Exposed for tests + handler. */
export function generateLUT(preset: LutPreset, size = LUT_3D_SIZE): string {
  const fn = TRANSFORMS[preset];
  if (!fn) throw new Error(`generateLUT: unknown preset ${preset}`);
  const lines: string[] = [
    `TITLE "videocursor/${preset}"`,
    `LUT_3D_SIZE ${size}`,
    "DOMAIN_MIN 0.0 0.0 0.0",
    "DOMAIN_MAX 1.0 1.0 1.0",
  ];
  const denom = size - 1;
  // .cube ordering: r fastest, then g, then b.
  for (let bi = 0; bi < size; bi++) {
    const b = bi / denom;
    for (let gi = 0; gi < size; gi++) {
      const g = gi / denom;
      for (let ri = 0; ri < size; ri++) {
        const r = ri / denom;
        const [rr, gg, bb] = fn(r, g, b);
        lines.push(`${fmt(rr)} ${fmt(gg)} ${fmt(bb)}`);
      }
    }
  }
  return lines.join("\n") + "\n";
}

// --- math helpers -----------------------------------------------------------

function clamp(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.min(1, Math.max(0, v));
}

function mix(a: number, b: number, t: number): number {
  return a * (1 - t) + b * t;
}

function luma(r: number, g: number, b: number): number {
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

function fmt(n: number): string {
  // 6 decimal places — matches Resolve .cube precision and keeps the file
  // text compact.
  return n.toFixed(6);
}
