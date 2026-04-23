# Freeze handoff — Google Vertex env vars for GEN-3

**Status:** needs boss approval
**Owner until approved:** GEN track (filed 2026-04-23 by the GEN specialist agent)
**Contract touched:** `.env.example` + `lib/env.ts` (both frozen at SETUP-3)

## What we want to add

Two (or three) new names in `.env.example`, no semantic change to any existing var:

```
GOOGLE_VERTEX_PROJECT_ID          # required
GOOGLE_APPLICATION_CREDENTIALS    # path to service-account JSON
# — or —
GOOGLE_VERTEX_CREDENTIALS_JSON    # same JSON inline (for serverless)
```

`lib/env.ts` would add them as `z.string().optional()` (Vertex stays
dark until both `GOOGLE_VERTEX_PROJECT_ID` and one of the credentials
paths are present).

## Why

GEN-3 ships `generate_video model='veo-3'` as a **Vertex-AI-only** tier
per the boss's direction (commit `c92e805`). The handler currently
throws `model_unavailable` when Vertex creds are absent — no Replicate
call, no spend. To actually exercise the premium tier we need these
env vars wired; today they're referenced only in
`docs/agents/gen-models.md`, which means devs have to rediscover the
names from prose.

## Why it's blocked

Adding env vars touches the SETUP-3 freeze (`.env.example` + `lib/env.ts`).
AGENT_WORKFLOW §10.1 / `docs/contracts-frozen.md` §8 requires an explicit
handoff before any frozen contract changes.

Veo 3 also has real money attached — Vertex pricing is ~$0.40/output-s,
so an 8 s clip is $3.20. PRD §16 budgets ~$1,250 for 500 test videos;
enabling Veo bites into that. Worth a deliberate approval, not a
freeze-bending defaults-bump.

## Proposed when

- **Unblock trigger:** boss confirms Vertex budget + creates a GCP
  service account with Vertex AI permissions.
- **Impact if we never add them:** GEN-3 stays stubbed as
  `model_unavailable`. Nothing else breaks. Wan (GEN-1) and Kling
  (GEN-2) remain the working tiers.
- **Fallback:** Google publishes an official `google/veo-3-fast` model
  on Replicate (pinned in `lib/tools/providers/replicate-models.ts`).
  The handler is wired to fall through to that Replicate pin the moment
  `vertexCredsPresent()` returns `true`, so if Vertex turns out to be
  operationally painful we can flip to the Replicate route without
  changing this env shape.

## Checklist when approved

1. Add the three names to `.env.example` (empty values).
2. Extend the zod schema in `lib/env.ts` with `.optional()` entries.
3. Update `docs/contracts-frozen.md` §1 to list them as part of the
   frozen surface.
4. Populate `.env.local` from the GCP service-account key.
5. Re-run `RUN_LIVE=1 pnpm demo:gen1 --model veo-3 --duration 8` to
   smoke the premium tier.

Tag this PR `needs boss approval` when it goes up.
