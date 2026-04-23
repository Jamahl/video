# SG-3 — Ground plane + horizon derivation

## Task

SG-3 from `TASKS.md`: classical, pure-CPU ground-plane fit on a depth
map. Returns normal + horizon.

## Shipped

- `lib/sg/ground-plane.ts`
  - `fitGroundPlane(frames, options?) → GroundPlane`
  - Least-squares plane fit `d = a·x + b·y + c` on sub-sampled points
    from the bottom `bottomRatio` (default 1/3) of every frame.
  - Direct 3×3 normal-equations solve via Cramer's rule; degenerate
    geometry falls back to a flat plane at the sample mean.
  - Normal = `normalize(−a, −b, 1)` in (x, y, depth) space.
  - Horizon row = `y` at which `plane(W/2, y)` equals a percentile
    (default 95th) of all sampled depths. Clamped to `[0, 1]`.
  - Returns `{normal, horizon_y_ratio, y_horizon_px,
    ground_depth_mean, plane, samples}` so SG-4 has the PRD §5
    `ground_plane.{y_horizon_px, normal}` fields *and* the extras
    (`horizon_y_ratio`, `ground_depth_mean`) the boss asked for.
- `lib/sg/ground-plane.test.ts` — 10 unit tests over synthetic depth
  maps:
  - pure vertical gradient → recovers `b ≈ slope`, matches expected
    normal direction
  - horizon row lands within ±5% of the analytic answer (SG-3 gate)
  - horizontal-only gradient → no vertical horizon → falls back to 0
  - uniform depth → flat plane, normal along camera axis
  - multi-frame averaging, small `bottomRatio`, malformed input,
    under-sampled input, unit-length normals, mean depth over the
    sampled slab.

Pure CPU. No Replicate / OpenAI / ffmpeg. No frozen surfaces touched.

## Verification

- `pnpm typecheck` — pass
- `pnpm lint` — pass
- `pnpm test` — 228/228 pass (10 new in `lib/sg/ground-plane.test.ts`)
- `pnpm build` — pass
