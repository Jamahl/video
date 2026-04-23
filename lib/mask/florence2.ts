import "server-only";
import { replicate } from "@/lib/clients/replicate";
import { log } from "@/lib/log";
import { extractAnchorFrame } from "@/lib/mask/frame";
import { bboxArea, parseFlorence2Text } from "@/lib/mask/parse";
import type {
  AnchorFrame,
  FrameSize,
  GroundResult,
} from "@/lib/mask/types";
import { modelId } from "@/lib/mask/versions";

const FLORENCE_TASK_INPUT = "Caption to Phrase Grounding";

type Florence2Raw = {
  text: string;
  img?: string;
};

function confidenceFromCount(n: number): number {
  if (n === 0) return 0;
  if (n === 1) return 1;
  return 0.7;
}

export type GroundTextOptions = {
  /** Pre-extracted anchor frame. Skip if caller already has it. */
  anchor?: AnchorFrame;
  /** Optional frame size hint forwarded to SAM2 downstream. */
  frameSize?: FrameSize;
};

/**
 * MASK-1: Florence-2 grounding wrapper.
 *
 * Returns `confidence = 0` when Florence-2 produces no bbox — caller should
 * map that to the `object_not_found` error per PRD §E.5.
 */
export async function groundText(
  videoUrl: string,
  text: string,
  anchorFrameT = 0,
  options: GroundTextOptions = {},
): Promise<GroundResult> {
  if (!text.trim()) {
    throw new Error("groundText: text is required");
  }
  const anchor =
    options.anchor ?? (await extractAnchorFrame(videoUrl, anchorFrameT));
  const output = (await replicate().run(modelId("florence2"), {
    input: {
      image: anchor.imageUrl,
      task_input: FLORENCE_TASK_INPUT,
      text_input: text,
    },
  })) as Florence2Raw | Florence2Raw[];

  const raw = Array.isArray(output) ? output[0] : output;
  const rawText = typeof raw?.text === "string" ? raw.text : "";
  if (!rawText) {
    log.warn({ videoUrl, text, anchorFrameT }, "florence2: empty text response");
    return emptyResult(anchor, options.frameSize);
  }
  const parsed = parseFlorence2Text(rawText);
  if (parsed.bboxes.length === 0) {
    log.info({ videoUrl, text }, "florence2: no bboxes returned");
    return emptyResult(anchor, options.frameSize);
  }
  const candidates = parsed.bboxes
    .map((bbox, i) => ({
      bbox,
      label: parsed.labels[i] ?? text,
      areaPx: bboxArea(bbox),
    }))
    .sort((a, b) => b.areaPx - a.areaPx);
  const top = candidates[0];
  return {
    bbox: top.bbox,
    label: top.label,
    confidence: confidenceFromCount(candidates.length),
    candidates,
    anchor,
    frameSize: options.frameSize,
  };
}

function emptyResult(
  anchor: AnchorFrame,
  frameSize: FrameSize | undefined,
): GroundResult {
  return {
    bbox: { x1: 0, y1: 0, x2: 0, y2: 0 },
    label: "",
    confidence: 0,
    candidates: [],
    anchor,
    frameSize,
  };
}
