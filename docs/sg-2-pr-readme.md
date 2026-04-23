# SG-2 — Scene reasoning (GPT-4o structured JSON)

## Task

SG-2 from `TASKS.md`: prompt GPT-4o vision over N sampled frames for
`{camera, lighting, recommended_placement}` per PRD §5 Stage 3.5 output
shape. Enforce via a JSON schema.

## Shipped

- `lib/models/scene-reasoning.ts` —
  - `sceneReasoningPrompt` — SG-2 system prompt, kept local to the SG
    track because `prompts/` is frozen per
    `docs/contracts-frozen.md` §8 / `AGENT_GUIDE.md` §7. Handles the
    "proposed object" vs "no object" branches per PRD Example 4.
  - `SCENE_REASONING_MODEL = "gpt-4o"` (pinned).
  - `sceneReasoningSchema` — zod runtime validator.
  - `SCENE_REASONING_JSON_SCHEMA` — hand-written JSON schema sent to
    OpenAI with `strict: true`. Every `type: "object"` carries
    `additionalProperties: false` and lists every property in `required`,
    per the Structured Outputs constraint. The `shadow_offset_px` tuple
    uses `prefixItems` + `items: false` + `minItems/maxItems: 2`.
  - `runSceneReasoning({frameUrls, proposedObject?})` — submits the
    prompt + frame images, validates the JSON response, wraps all
    failures as `SceneReasoningError` with `code = "vision_api_failed"`
    per PRD §E.5.
- `lib/models/scene-reasoning.test.ts` — 17 unit tests covering:
  - Strict-mode shape invariants on the JSON schema.
  - Zod accept/reject on enum, range, tuple length.
  - Prompt branching with/without a proposed object.
  - OpenAI request shape (model, response_format, one `image_url` part
    per frame, `detail: "low"`).
  - Error wrapping: empty frames, network failure, non-JSON content,
    schema-fail content, empty content.
  - A 10-fixture batch that validates through the schema (SG-2 gate's
    10/10 shape target — swap in real fixtures in SG-4).

## SG-2 acceptance

- 10/10 shape agreement — covered by the 10-fixture batch test.
- ≥7/10 lighting agreement vs human labels — requires live clips.
  Wired in SG-4's live test (`RUN_LIVE=1`) once the fixture bucket is
  seeded; not a unit-test concern.

## Verification

- `pnpm typecheck` — pass
- `pnpm lint` — pass
- `pnpm test` — 115/115 pass (17 new)
- `pnpm build` — pass
