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
| `kling-2.1` (GEN-2, T2V mid-tier) | `kwaivgi/kling-v2.1-master` | `6a190b5a360fcfd057b6e702f9cdc7352a8e3f08dba0ded31cd1988991bf14a2` |
| `veo-3` (GEN-3, premium — **Vertex-gated**, see below) | `google/veo-3-fast` | `368d4063e21ecf73746b8e6d27989837d97ba07b5eca43a4e5488c852e10c2ec` |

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
- `kling-2.1` (Master) @ 5 s ≈ **$1.40** (10 s ≈ **$2.80**)
- `veo-3-fast` @ 8 s ≈ **$3.20**

## GEN-4 — i2v smoke results (2026-04-23)

`RUN_LIVE=1 pnpm demo:gen4` runs three reference images through Wan 2.2
i2v and asserts each returns a signed `video_url` that HEADs 200 with
`duration_s > 0`.

| Case | Reference image | Elapsed | Duration | COGS | HEAD |
|------|-----------------|--------:|---------:|-----:|-----:|
| `dog-portrait` | `picsum.photos/id/237/512/912` | 85.8 s | 5.06 s | $0.23 | 200 |
| `mountain-landscape` | `picsum.photos/id/1011/512/912` | 70.0 s | 5.06 s | $0.15 | 200 |
| `urban-street` | `picsum.photos/id/1084/512/912` | 85.0 s | 5.06 s | $0.15 | 200 |

Result: **3/3 pass**. Handler routes to the `wan-2.2-i2v-fast` pin the
moment `reference_image_url` is supplied with `model='wan-2.2'`; each run
downloaded its MP4, uploaded to the `videos` bucket, and persisted a
`videos` row with `source_type='generated'`. Visible-conditioning check
on the three output clips is still human-in-the-loop — run the script,
open the three printed URLs.

Replicate note: low-credit accounts (`< $5`) are throttled to 6 req/min
with burst 1. The smoke spaces each call 12 s apart and the runner at
`lib/tools/providers/replicate-run.ts` honors `retry_after` on 429s with
exponential backoff (4 attempts) so the handler never surfaces a raw
rate-limit error when it can wait it out.

## GEN-3 — Veo 3 Vertex gating

The boss's direction for GEN-3 treats Veo 3 as a **Google Vertex AI**
product, not a Replicate model, so the handler refuses to dispatch Veo
calls until Vertex credentials are present in `.env.local`.

Required env (not in `.env.example` yet — SETUP freeze: adding requires a
handoff):

- `GOOGLE_VERTEX_PROJECT_ID` — GCP project id
- `GOOGLE_APPLICATION_CREDENTIALS` *(or)* `GOOGLE_VERTEX_CREDENTIALS_JSON`
  — path to a service-account JSON key *or* the JSON inline

Behavior today:

- `generate_video model='veo-3'` → throws `model_unavailable: veo-3 requires
  Google Vertex AI credentials …`. No cost is incurred.
- The error surfaces the projected cost (for logging / telemetry) and a
  pointer back to this file.

**Note for boss / ORC:** Replicate does host a Google-published
`google/veo-3-fast` model (pinned above). If the Vertex route turns out to
be operationally painful, the handler is wired to fall through to the
Replicate pin the moment `vertexCredsPresent()` returns `true` — so a
later switch is a one-flag change, not a refactor. Left off-by-default to
respect the GEN-3 direction.

## Notes

- Kling 2.1 **Master** is used (not the bare `kwaivgi/kling-v2.1`): the
  non-master variant is image-to-video only on Replicate (requires
  `start_image`). Master accepts prompt-only and an optional `start_image`,
  so it covers both T2V and i2v from a single pin.
- Kling accepts `duration ∈ {5, 10}` and `aspect_ratio ∈ {16:9, 9:16, 1:1}`.
  The handler snaps: `duration_s ≥ 8 → 10` else `5`; `4:5 → 9:16`. Callers
  get no error for an off-grid aspect ratio — just the nearest legal one.
- Wan 2.2 fast pins (t2v and i2v) require `81 ≤ num_frames ≤ 121` and
  `fps ∈ [8, 16]`. Minimum deliverable clip length is therefore `81/16 ≈
  5.06 s` — `duration_s` below that is rounded up. Handler emits
  `interpolate_output=true` so the delivered MP4 plays at 30 FPS regardless
  of the base frame count.
- Veo 3 caps `duration` at 8 s on Replicate.
