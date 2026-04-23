# SG-1 — Depth-Anything v2 wrapper (PR README)

## Task

SG-1 from `TASKS.md`: Replicate call for per-frame depth. Output a
video-format depth asset stored in the `depth` bucket.

## Pinned Replicate model

| Field | Value |
|-------|-------|
| Model | `chenxwh/depth-any-video` |
| Version | `4055afe2aba32ab3d2dbccc4fabb240bf643db7fe56f33c1f9535d948b219495` |
| Released | 2024-10-20 |
| Input | `input_image_or_video` (uri), `input_is_video: true`, `num_frames`, `max_resolution` |
| Output | Video URL (depth frames) |

Pin lives in `lib/models/depth.ts#DEPTH_ANY_VIDEO_VERSION`.

## Why Depth Any Video instead of Depth-Anything v2

PRD §5 Stage 3.5 lists "Depth-Anything v2 or Marigold (Replicate)".
Depth-Anything v2 on Replicate (`chenxwh/depth-anything-v2`,
`cjwbw/depth-anything-v2`) is **image-only**. Stage 3.5 needs per-frame video
depth. `chenxwh/depth-any-video` (NeurIPS 2024) is the video-native evolution
of the Depth-Anything lineage — same authors, same pretraining path, designed
for temporally-stable video depth. It is the correct pin for this task.

If Stage 3.5 eval later shows v2-on-frames is needed, we can swap by editing
`DEPTH_ANY_VIDEO_VERSION`; no contract change.

## Verification

- `pnpm typecheck` — pass
- `pnpm lint` — pass
- `pnpm test` — 30/30 pass (6 new unit tests in `lib/models/depth.test.ts`)
- `pnpm build` — pass

Live-API run (`RUN_LIVE=1`) not wired for SG-1; SG-4 end-to-end test will
cover it.
