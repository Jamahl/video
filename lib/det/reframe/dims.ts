// Canonical output dimensions per target aspect_ratio. Picked to be a round
// 1080p-class resolution per orientation so every reframe result snaps to a
// familiar size regardless of the source clip's native resolution.

export type AspectRatio = "9:16" | "1:1" | "16:9" | "4:5";

export type Dims = { w: number; h: number };

const DIMS: Record<AspectRatio, Dims> = {
  "16:9": { w: 1920, h: 1080 },
  "9:16": { w: 1080, h: 1920 },
  "1:1": { w: 1080, h: 1080 },
  "4:5": { w: 1080, h: 1350 },
};

export function targetDims(aspect: AspectRatio): Dims {
  return DIMS[aspect];
}

/** target_ratio = w / h. Small helper used in ffmpeg crop expressions. */
export function targetRatio(aspect: AspectRatio): number {
  const { w, h } = DIMS[aspect];
  return w / h;
}
