// Pure, server-only-free helpers shared by MASK wrappers. Kept separate so
// vitest can import them without pulling in `server-only`.

import type { BoundingBox } from "@/lib/mask/types";

export type Florence2Parsed = {
  bboxes: BoundingBox[];
  labels: string[];
};

/**
 * Parse the stringified Python dict that Florence-2 returns.
 *
 * Example for CAPTION_TO_PHRASE_GROUNDING:
 *   "{'<CAPTION_TO_PHRASE_GROUNDING>': {'bboxes': [[34.2, 160.0, 597.4, 371.7]], 'labels': ['red jacket']}}"
 */
export function parseFlorence2Text(text: string): Florence2Parsed {
  const bboxes = parseBboxes(text);
  const labels = parseLabels(text);
  if (labels.length !== bboxes.length) {
    while (labels.length < bboxes.length) labels.push("");
  }
  return { bboxes, labels };
}

function parseBboxes(text: string): BoundingBox[] {
  const match = text.match(
    /'bboxes'\s*:\s*\[\s*(\[[^\]]*\](?:\s*,\s*\[[^\]]*\])*)\s*\]/,
  );
  if (!match) return [];
  const out: BoundingBox[] = [];
  const boxRe = /\[([^\]]+)\]/g;
  let m: RegExpExecArray | null;
  while ((m = boxRe.exec(match[1])) !== null) {
    const nums = m[1]
      .split(",")
      .map((s) => Number.parseFloat(s.trim()))
      .filter((n) => Number.isFinite(n));
    if (nums.length === 4) {
      const [x1, y1, x2, y2] = nums;
      out.push({ x1, y1, x2, y2 });
    }
  }
  return out;
}

function parseLabels(text: string): string[] {
  const match = text.match(/'labels'\s*:\s*\[([^\]]*)\]/);
  if (!match) return [];
  const inner = match[1].trim();
  if (!inner) return [];
  const out: string[] = [];
  const labelRe = /'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)"/g;
  let m: RegExpExecArray | null;
  while ((m = labelRe.exec(inner)) !== null) {
    out.push((m[1] ?? m[2] ?? "").replace(/\\'/g, "'"));
  }
  return out;
}

export function bboxArea({ x1, y1, x2, y2 }: BoundingBox): number {
  return Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
}

/**
 * Replicate SDK responses can be `string`, `string[]`, `FileOutput`, or
 * `FileOutput[]`. Normalize to URL strings.
 */
export function normalizeUrls(output: unknown): string[] {
  if (output == null) return [];
  if (typeof output === "string") return [output];
  if (Array.isArray(output)) return output.flatMap((item) => normalizeUrls(item));
  if (typeof output === "object") {
    const maybe = output as { url?: unknown };
    if (typeof maybe.url === "function") {
      try {
        const u = (maybe.url as () => URL | string)();
        const s = typeof u === "string" ? u : u.toString();
        return s ? [s] : [];
      } catch {
        return [];
      }
    }
    if (typeof maybe.url === "string") return [maybe.url];
  }
  return [];
}
