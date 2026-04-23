# MASK pipeline — pinned Replicate model versions

This is the only README that specialist agents on other tracks should trust for
the MASK pipeline's external contracts (model IDs). Bumping a pin requires
re-running the Week-2 gate set (≥7/10 clips at `quality_score ≥ 0.8`).

All versions also live in `lib/mask/versions.ts` — that is the source of truth
for the code; this file is the plaintext mirror.

| Role | Replicate slug | Version | Notes |
|------|----------------|---------|-------|
| Anchor frame extraction | `fofr/video-to-frames` | `ad9374d1b385c86948506b3ad287af9fca23e796685221782d9baa2bc43f14a9` | No single-frame option; we pull at fps=1 (fps=2 for fractional `anchorFrameT`) and pick the closest index. Acceptable for ≤30 s prototype clips. |
| Florence-2 grounding (MASK-1) | `lucataco/florence-2-large` | `da53547e17d45b9cfb48174b2f18af8b83ca020fa76db62136bf9c6616762595` | Called with `task_input = "Caption to Phrase Grounding"`. Output `text` is a Python-dict string; parsed locally in `florence2.ts`. |
| SAM2 propagation (MASK-2) | `meta/sam-2-video` | `33432afdfc06a10da6b4018932893d39b0159f838b6d11dd1236dff85cc5ec1d` | Click-based prompts only (no bbox input). Wrapper clicks the bbox centre. `mask_type=binary`, `output_video=true`. Output lives on Replicate's CDN for ~24 h — MASK-4 mirrors the asset into the `masks` bucket. |
| RVM matting refinement (MASK-3) | `arielreplicate/robust_video_matting` | `73d2128a371922d5d1abf0712a1d974be0e4e2358cc1218e4e34714767232bac` | End-to-end on source video — does NOT accept a mask input. Wrapper still takes `maskVideoUrl` and echoes it through so MASK-4 can fuse (SAM2 binary selection) × (RVM soft matte) at a single call site. Default `output_type=alpha-mask`. |

## Why these choices

- **`lucataco/florence-2-large`** is the most-run Florence-2 variant on
  Replicate (~1M runs). Grounding task supports arbitrary text via
  `text_input`, exactly what the `object_description` tool input needs.
  Florence-2 CAPTION_TO_PHRASE_GROUNDING does **not** emit per-box scores, so
  `GroundResult.confidence` is a coverage proxy:
  - `1.0` → exactly one bbox (unambiguous).
  - `0.7` → multiple bboxes (ambiguous grounding; caller may want to ask).
  - `0.0` → no bbox (map to `object_not_found`).

- **`fofr/video-to-frames`** is used because neither Florence-2 nor SAM2 will
  accept a video URL + single timestamp. DET-1 has not shipped an ffmpeg
  container yet, so the MASK track pulls frames via a small Replicate model
  rather than embedding its own ffmpeg. Revisit once DET-1 lands: a direct
  ffmpeg-in-Trigger.dev path will be faster and cheaper.

## Usage

```ts
import { groundText } from "@/lib/mask/florence2";
import { propagateMask } from "@/lib/mask/sam2";
import { refineMatte } from "@/lib/mask/rvm";

const grounded = await groundText(videoUrl, "red jacket", 0);
if (grounded.confidence === 0) {
  // map to error_modes: ["object_not_found"]
}

const propagated = await propagateMask(videoUrl, grounded.bbox, 0, {
  videoFpsHint: 30,
});

const refined = await refineMatte({
  videoUrl,
  maskVideoUrl: propagated.maskVideoUrl,
  outputType: "alpha-mask",
});
// refined.matteUrl — short-lived Replicate CDN URL (soft-edged matte).
// MASK-4 fuses SAM2 binary + RVM alpha and re-uploads to bucket `masks`.
```

## Known limitations (prototype)

- **No bbox prompt on SAM2.** `meta/sam-2-video` accepts click coordinates,
  not bounding boxes. We click the bbox centre, which fails on annulus-shaped
  objects — MASK-5 (`/api/mask/correct`) covers the retry path.
- **Frame-index math assumes 30 fps** unless the caller passes
  `videoFpsHint`. Index drift compounds on clips with unusual framerates.
- **Mask persistence** is MASK-4's responsibility. Wrappers return the raw
  Replicate CDN URL for simplicity.
- **RVM does not consume the SAM2 mask.** `arielreplicate/robust_video_matting`
  is end-to-end on the source video. The wrapper takes `maskVideoUrl` for
  API symmetry but forwards it only to the caller; fusion is MASK-4's job
  (likely: intersect SAM2 binary with RVM alpha, then gaussian-feather the
  boundary).
