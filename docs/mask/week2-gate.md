# Week-2 gate — `mask_object`

Run date: 2026-04-23

Pass criterion (per boss instruction): **≥8/10 clips produce a non-empty mask**
(pipeline succeeds end-to-end AND the RVM matte exceeds
4000 bytes on download).

Manifest: `scripts/mask/week2-gate.manifest.json`

## Verdict

✅ PASS — 10/10 non-empty mask.

## Results

| # | clip | prompt | pass | florence_confidence | quality_score | matte_bytes | elapsed | error |
|---|------|--------|------|--------------------|---------------|-------------|---------|-------|
| 01 | `01_butter` | `hand` | ✅ | 0.70 | 0.60 | 7307123 | 137924 ms |  |
| 02 | `02_mammoth` | `elephant` | ✅ | 0.70 | 0.60 | 6493380 | 119509 ms |  |
| 03 | `03_bees` | `flower` | ✅ | 0.70 | 0.60 | 946303 | 60896 ms |  |
| 04 | `04_hunyuan` | `person` | ✅ | 1.00 | 1.00 | 105662 | 38762 ms |  |
| 05 | `05_v2f_out` | `clouds` | ✅ | 0.70 | 0.60 | 1061519 | 43156 ms |  |
| 06 | `06_mochi` | `person` | ✅ | 1.00 | 1.00 | 20309 | 104602 ms |  |
| 07 | `07_wan_t2v` | `person` | ✅ | 1.00 | 1.00 | 21091 | 97157 ms |  |
| 08 | `08_wan_i2v` | `person` | ✅ | 1.00 | 1.00 | 1061918 | 60096 ms |  |
| 09 | `09_kling` | `person` | ✅ | 1.00 | 1.00 | 2689980 | 60605 ms |  |
| 10 | `10_seedance` | `person` | ✅ | 1.00 | 1.00 | 2073307 | 70396 ms |  |

## Pipeline

Every clip runs:

1. `masking` — Florence-2 `Caption to Phrase Grounding` on the anchor frame at t=0.
2. `propagating` — SAM2 (`meta/sam-2-video`) clicks the bbox centre,
   `mask_type=binary`, `output_video=true`.
3. `compositing` — RVM (`arielreplicate/robust_video_matting`) runs on the
   source video with `output_type=alpha-mask`.
4. `downloading` — matte → in-memory upload (Supabase `masks` bucket in
   production; this harness fakes the upload so the gate does not depend on
   Supabase availability).
5. `verifying` — `quality_score` computed + `masks` row (faked here).

## Known caveats

- Florence-2 `confidence` is a coverage proxy, not a real score: 1 if the
  grounding returned exactly one bbox, 0.7 on multiples, 0 on miss.
- RVM on Replicate is end-to-end on the source video — it does **not** consume
  the SAM2 mask. The returned `mask_url` is therefore an RVM-refined alpha
  matte for the visually salient foreground, not a text-constrained selection.
  SAM2's binary selection is recorded in `sam2_selection_url` for KARD-6
  fusion.
- Failures with `object_not_found` indicate Florence-2 could not ground the
  prompt on the anchor frame. Swap the prompt or use MASK-5's point-prompt
  correction endpoint.

## Reproduction

```bash
RUN_LIVE=1 pnpm tsx scripts/mask/week2-gate.ts
# or override the manifest:
RUN_LIVE=1 pnpm tsx scripts/mask/week2-gate.ts --manifest scripts/mask/week2-gate.manifest.json
```
