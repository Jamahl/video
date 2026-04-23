# GEN track — Replicate model pin

Every Replicate version is pinned in `lib/tools/providers/replicate-models.ts`.
Bumping a version is a **deliberate, documented change** — open a dedicated PR,
re-run the EVAL-5 recolor gate comparison, and update this file.

Query latest versions:

```
curl -s -H "Authorization: Bearer $REPLICATE_API_TOKEN" \
  https://api.replicate.com/v1/models/<owner>/<name> | jq '.latest_version.id'
```

## Pinned as of 2026-04-23

| Tier (`generate_video.model`) | Model slug | Version |
|-------------------------------|------------|---------|
| `wan-2.2` (default, text-to-video) | `wan-video/wan-2.2-t2v-fast` | `c483b1f7b892065bc58ebadb6381abf557f6b1f517d2ff0febb3fb635cf49b4d` |
| `wan-2.2` + `reference_image_url` (i2v, GEN-4) | `wan-video/wan-2.2-i2v-fast` | `4eaf2b01d3bf70d8a2e00b219efeb7cb415855ad18b7dacdc4cae664a73a6eea` |
| `kling-2.1` (GEN-2) | `kwaivgi/kling-v2.1` | `daad218feb714b03e2a1ac445986aebb9d05243cd00da2af17be2e4049f48f69` |
| `veo-3` (GEN-3, premium) | `google/veo-3-fast` | `368d4063e21ecf73746b8e6d27989837d97ba07b5eca43a4e5488c852e10c2ec` |

## Cost ceilings

`DEFAULT_MAX_COST_USD = 5` in `lib/tools/handlers/generate-video.ts` is the
per-video soft cap enforced before we spend. Projection modes are defined
in `replicate-models.ts#projectedCostUsd`:

- **per-predict-second** (Wan 2.2): upper-bound `usdPerSecond × budgetSeconds`;
  `cogs_usd` reconciled from `metrics.predict_time`.
- **per-output-second** (Kling, Veo): `usdPerSecond × duration_s`, used for
  both the guard and COGS.

Rough per-tier spend (tune from Replicate billing in EVAL-4):

- `wan-2.2` t2v ~77 s predict on a 10 s request ≈ **$0.31**
- `kling-2.1` @ 5 s ≈ **$0.70**
- `veo-3-fast` @ 8 s ≈ **$3.20**

## Notes

- Kling v2.1 via Replicate **requires** `start_image` — treated as i2v-only
  from the handler's point of view. Pure text-to-video Kling is not exposed
  on Replicate at this pin; revisit if kwaivgi ships a T2V variant.
- Wan 2.2 t2v-fast caps `num_frames` around 81 for best-quality output; the
  handler clamps `num_frames = round(duration_s * 16)` into `[41, 161]` and
  leaves `interpolate_output=true` so the delivered clip plays back at 30 FPS.
- Veo 3 caps `duration` at 8 s on Replicate.
