// MASK pipeline shared types. Kept track-local (not frozen) —
// track owner may evolve these until MASK-4 ships.

export type BoundingBox = {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
};

export type FrameSize = {
  width: number;
  height: number;
};

export type AnchorFrame = {
  /** Signed (or public) URL of the PNG/JPEG anchor frame. */
  imageUrl: string;
  /** Seconds from the start of the video this frame was sampled at. */
  tSeconds: number;
  /** Optional frame index within the fofr/video-to-frames output. */
  frameIndex?: number;
};

export type GroundResult = {
  /** Top-ranked bounding box in absolute pixel coords on the anchor frame. */
  bbox: BoundingBox;
  /** Text label Florence-2 echoed back for this bbox. */
  label: string;
  /**
   * Confidence proxy in [0, 1]. Florence-2 CAPTION_TO_PHRASE_GROUNDING does
   * not return per-box scores, so we use:
   *   1.0 if exactly one bbox matches the query text
   *   0.7 if multiple bboxes match (lower — ambiguous grounding)
   *   0.0 if no bbox is returned (caller should map to `object_not_found`)
   */
  confidence: number;
  /** All candidate bboxes returned, ranked largest-area first. */
  candidates: Array<{ bbox: BoundingBox; label: string; areaPx: number }>;
  /** Resolved anchor frame this bbox lives on. */
  anchor: AnchorFrame;
  /** Pixel dimensions of the anchor frame (needed by SAM2). */
  frameSize?: FrameSize;
};
