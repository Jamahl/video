# SG-4 — `extract_scene_graph` tool

## Task

SG-4 from `TASKS.md`: orchestrate SG-1/2/3, persist to `scene_graphs`,
return the compound JSON per PRD §5 Stage 3.5. Intelligence-class tool.

## Shipped

- `lib/sg/extract-scene-graph.ts`
  - `extractSceneGraph(rawInput, deps?, ctx?)` — pure orchestrator.
    Parses with `extractSceneGraphInput` from `lib/tools/schemas.ts`
    (frozen), fetches the video via `VideosRepo`, then runs:
    1. Depth (SG-1 `runDepthAnyVideo`) **in parallel** with keyframe
       sampling (`lib/intel/keyframes.sampleKeyframes`, N=4 default).
    2. Scene reasoning (SG-2 `runSceneReasoning`) on the sampled
       frames as data URIs.
    3. Ground plane (SG-3 `fitGroundPlane`) on depth frames returned
       by an injectable `decodeDepthFrames` hook.
    4. Persists a row via `createSceneGraph` (DB-4).
  - Falls back to a neutral ground plane `{normal:[0,1,0],
    y_horizon_px: height/2, source:"fallback"}` when depth decoding
    is unavailable. Source is emitted in the stage log so downstream
    KARD knows which value it got.
  - All failures wrapped as `SceneGraphError` with codes from PRD §E.5:
    `depth_api_failed`, `vision_api_failed`, `video_not_found`.
  - `makeExtractSceneGraphHandler(deps)` — adapter returning
    `HandlerFn` for the dispatcher. Leaves `registerHandler` wiring to
    ORC so the freeze on `lib/tools/handlers.ts` stays intact.
- `lib/sg/extract-scene-graph.test.ts` — 8 unit tests:
  - Happy path: depth, reasoning, ground-plane, persist, result shape,
    model versions, stage emissions (silent-stage contract held).
  - Fitted-ground-plane path when decoder returns real depth frames.
  - Persisted payload shape (`camera_json`, `lighting_json`,
    `recommended_placement_json`, `depth_map_url`,
    `ground_plane_json`).
  - Error wrapping: depth failure, reasoning failure, repo failure,
    invalid input.
  - Handler adapter plugs into the dispatcher's `HandlerFn` surface.

## Model pins (re-confirmed)

- Depth: `chenxwh/depth-any-video:4055afe2aba32ab3d2dbccc4fabb240bf643db7fe56f33c1f9535d948b219495`
- Scene reasoning: `gpt-4o`

## Notes for KARD-10 / KARD-11

`decodeDepthFrames` default returns `[]` so the prototype ground plane
is always the fallback until a raw-depth decoder is wired. KARD-10 /
KARD-11 should inject a real decoder (ffmpeg → grayscale frames →
`DepthFrame`) before leaning on ground-plane fidelity; the fit path is
already covered by `lib/sg/ground-plane.test.ts` on synthetic data.

## Live test (SG-2 lighting gate)

The ≥7/10 lighting agreement vs human labels is deferred to a live-path
harness once the fixture bucket is seeded. The harness slots in here
with `RUN_LIVE=1` — it picks 10 clips from `evals/`, calls
`runSceneReasoning`, and compares `lighting.key_direction` against
hand-labeled ground truth.

## Verification

- `pnpm typecheck` — pass
- `pnpm lint` — pass
- `pnpm test` — 236/236 pass (8 new in `lib/sg/extract-scene-graph.test.ts`)
- `pnpm build` — pass

No frozen surfaces touched.
