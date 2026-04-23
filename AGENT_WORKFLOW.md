# VideoCursor Prototype — Agent Workflow

This document defines how one setup agent and several specialist agents should work on the prototype without colliding, drifting scope, or breaking shared contracts.

It is the execution contract for `TASKS.md`.

---

## 1. Goal

The workflow is optimized for one thing:

- prove the prototype pipeline works
- do it with bounded, parallel specialist work
- keep shared contracts stable enough that agents can move independently

The **core proof path** is:

1. `generate_video` works through chat
2. deterministic tools work through chat
3. masking clears the Week 2 gate
4. `edit_region` recolor clears the Week 3 gate

Everything else is expansion work.

---

## 2. Execution phases

### Phase 0 — Setup agent only

The setup agent goes first.

Its job is to establish and freeze the shared execution surfaces that every other agent depends on.

Recommended setup-agent task bundle:

- `SETUP-1..3`
- `INF-1..4`
- `DB-1..2`
- `ORC-1`

The setup agent may also own adjacent glue work if it is required to finish the shared contract freeze.

### Phase 1 — Parallel foundation tracks

After `SETUP-3`, these tracks can run in parallel inside their ownership boundaries:

- `FE`
- `DB`
- `DET`
- `INTEL`
- `MASK`
- `SG`
- `GEN`
- `LORA`
- `ORC`

### Phase 2 — Integration for the core proof

Only after upstream dependencies are ready:

- `KARD` recolor path
- `VER`
- `EVAL`

This is the highest-priority integration phase.

### Phase 3 — Expansion work

Only after the Week 3 recolor gate is green:

- `KARD-8..11`
- `RST`
- deeper `SG` integration for insert / background replacement
- expansion eval runs

If Week 3 is red, stop expanding and triage the core path.

### Worktree policy

Yes — every agent that works in parallel after `SETUP-3` should use a **named git worktree**.

Why:

- isolates unstaged / staged changes per agent
- prevents branch-state collisions while tasks are concurrent
- keeps handoffs and PRs attributable to a single owner
- makes it safer to discard, rebase, or diff one agent's work without disturbing others

The only normal exception is the setup agent during Phase 0, because that agent works alone while shared contracts are still being frozen.

Recommended worktree names:

- `wt-setup` — setup agent during Phase 0
- `wt-fe` — frontend shell and chat UI agent
- `wt-db` — schema, storage, and repo-layer agent
- `wt-orc` — orchestrator and tool-dispatch agent
- `wt-det` — deterministic ffmpeg / export agent
- `wt-intel` — describe / transcribe / verify / scene-detect agent
- `wt-mask` — masking pipeline agent
- `wt-gen` — text-to-video generation agent
- `wt-lora` — LoRA training and cache agent
- `wt-kard` — recolor-first KARD integration agent
- `wt-ver` — verification agent
- `wt-eval` — eval harness and reliability dashboard agent
- `wt-sg` — Scene Graph agent
- `wt-rst` — restyle expansion agent
- `wt-integrate` — optional integration-owner worktree for staged merges across tracks

If one person or one agent owns multiple tightly related tracks, reuse is allowed only when the owned surfaces do not overlap with another active worktree.

---

## 3. Shared contract surfaces

These surfaces are frozen at `SETUP-3` and must not be changed casually:

- `.env.example` and env var names
- Supabase bucket names and signed-URL conventions
- initial DB schema and generated `types/db.ts`
- `lib/tools/schemas.ts`
- long-job event shape from PRD §E.4
- `jobs.status` values and `jobs.stage_logs_json` conventions
- canonical mock progress stream for FE / ORC integration
- fixture asset strategy used for mock flows and early integration

If an agent must change one of these, the change must be called out explicitly in the handoff.

---

## 4. Agent roles

## Setup agent

Owns:

- shared contract definition
- root execution docs
- env contract
- client singletons
- initial schema + generated types
- tool schema registry
- mock fixtures and canonical event stream

Expected surfaces:

- root docs
- `.env.example`
- `lib/clients/`
- `lib/tools/schemas.ts`
- `supabase/`
- `types/db.ts`
- shared fixture / mock files

Definition of done:

- `SETUP-3` is complete
- shared contract surfaces are documented
- downstream agents can start without guessing interfaces

## FE agent

Owns:

- app shell
- player
- chat UI
- version sidebar
- client-side event rendering
- compare view

Expected surfaces:

- `app/` non-API routes
- `components/`
- client hooks and UI utilities

Must not do without handoff:

- change the long-job event shape
- change tool input / output contracts
- invent mock event formats outside the canonical stream

## DB agent

Owns:

- migrations
- storage helpers
- repository layer
- version tree helper
- later eval tables if needed

Expected surfaces:

- `supabase/`
- `lib/storage.ts`
- `lib/repo/`
- `types/db.ts`

Must not do without handoff:

- change frozen schema after `SETUP-3`
- rename shared columns or bucket names silently

## ORC agent

Owns:

- `/api/chat`
- tool dispatcher
- prompt files
- SSE / Realtime bridge
- job dispatch behavior

Expected surfaces:

- `app/api/`
- `lib/tools/dispatch.ts`
- `prompts/`
- streaming / orchestration helpers

Must not do without handoff:

- change tool schema names or payloads
- change long-job event structure unilaterally

## DET agent

Owns:

- Trigger.dev ffmpeg workers
- deterministic edit handlers
- export flow

Expected surfaces:

- Trigger.dev task files for deterministic tools
- deterministic tool handler modules

Hard rule:

- do **not** implement `ffmpeg` in Vercel Edge for this prototype

## INTEL agent

Owns:

- `describe_video`
- `scene_detect`
- `transcribe`
- `verify_edit`

Expected surfaces:

- intelligence tool handlers
- PySceneDetect worker
- Whisper / OpenAI wrappers for these tasks

Hard rule:

- `scene_detect` runs in Trigger.dev Python

## MASK agent

Owns:

- Florence-2 grounding wrapper
- SAM2 propagation wrapper
- RobustVideoMatting refinement
- `mask_object`
- correction endpoint contract needed by FE

Expected surfaces:

- masking wrappers and mask tool implementation

## GEN agent

Owns:

- `generate_video`
- generation tier routing
- reference-image conditioning if supported

Expected surfaces:

- generation tool handlers and provider wrappers

## LORA agent

Owns:

- trainer wrapper
- latency validation
- cache reuse behavior

Expected surfaces:

- trainer wrapper files
- lora cache / reuse logic

## KARD integration agent

Owns:

- integration of the recolor-first KARD path
- anchor selection
- keyframe edit
- propagation
- composite
- one retry path once verification is wired

Start only after:

- `MASK-4`
- `INTEL-4`
- `ORC-4`

Hard rule:

- prove recolor first
- do not start expansion modes before the Week 3 gate result

## VER / EVAL agent

Owns:

- DINOv2 drift work
- retry logic wiring
- eval harness
- dashboard rollups
- gate documents

Hard rule:

- prioritize outcome metrics over elegant theory
- if a verifier does not improve outcomes, document it and simplify

## SG / RST expansion agents

Own only after the core proof is green:

- Scene Graph expansion for insert / background replacement
- restyle path
- expansion evals

---

## 5. Ownership rules

- one file has one owner at a time
- if two agents need the same file, one agent must hand off before the other edits it
- small, explicit handoffs beat parallel edits to shared files
- shared contracts are controlled by the setup agent until `SETUP-3`
- after `SETUP-3`, contract changes require an explicit handoff note

When in doubt:

- prefer creating a new file in your owned surface
- avoid editing another agent’s active file
- escalate shared-surface changes instead of freelancing them

---

## 6. Parallelization rules

Use parallel agents only where work is actually separable.

Good parallel work in this prototype:

- FE shell work against mock streams
- DB repo layer after schema freeze
- deterministic tool handlers
- intelligence wrappers
- masking wrappers
- generation wrappers
- LoRA experiments

Bad parallel work:

- multiple agents editing the same contract file
- expansion-mode work before recolor reliability is known
- changing schemas, tool payloads, and event shapes in parallel

The orchestration principle is:

- **code-defined workflows for predictable paths**
- **specialist agents for bounded subtasks**
- **integration only after interfaces are frozen**

---

## 7. Mock-first policy

Before using paid APIs or long-running workers, agents should use the shared mock path whenever possible.

Use mocks for:

- FE rendering
- ORC event translation
- version sidebar behavior
- basic long-job progress UX

Use live APIs only when the task actually requires them:

- provider wrapper validation
- end-to-end tool tests
- eval runs
- latency / quality spikes

This keeps cost and noise down while contracts are still settling.

---

## 8. Always / Ask first / Never

### Always

- read this document and the relevant task IDs before starting
- stay inside your ownership boundary
- use the canonical mock stream when mock validation is sufficient
- write down any contract touch in your handoff
- keep edits minimal and scoped to the task
- prove behavior with the smallest meaningful test

### Ask first

- changing a frozen shared contract after `SETUP-3`
- adding a new dependency that affects multiple tracks
- changing DB schema after downstream agents have started
- changing tool names, payloads, or event shapes
- changing the success gates or scope order
- introducing a new paid service not already in the plan

### Never

- run `ffmpeg` in Vercel Edge for this prototype
- self-host models during the prototype
- silently change another track’s contract
- start expansion work before the recolor gate is decided
- burn live-model budget when mocks validate the same surface
- claim a task is done without its stated end condition

---

## 9. Handoff template

Every agent handoff should include this exact structure.

```md
## Handoff

- **Task IDs**
  - SETUP-2, FE-3

- **Goal completed**
  - Added canonical mock progress stream and wired chat UI rendering to it.

- **Files touched**
  - path/to/file-a
  - path/to/file-b

- **Shared contracts touched**
  - none
  - or: updated long-job event payload to add `message`

- **Commands / checks run**
  - pnpm typecheck
  - pnpm test -- filter chat

- **Artifacts produced**
  - screenshot / preview / seed data / fixture name

- **Known blockers**
  - what is still broken or waiting on another track

- **Recommended next task**
  - FE-4 or ORC-6

- **Warnings**
  - anything another agent must know before editing nearby files
```

---

## 10. Integration rules

- integration happens in layers, not all at once
- the setup agent or designated integration owner decides merge order for shared surfaces
- the recolor path is the first serious cross-track integration target
- expansion integrations are blocked until the Week 3 gate is green

Recommended integration order:

1. shared contracts frozen
2. FE + ORC mock flow works
3. real `generate_video` wired
4. deterministic tool chain wired
5. masking path wired
6. KARD recolor path wired
7. verification + eval gates wired
8. expansion modes

---

## 10.1 SETUP-3 freeze declaration (2026-04-23)

Shared contracts are **frozen**. Specialist agents may now run in parallel inside
their owned surfaces. The authoritative snapshot lives at
[docs/contracts-frozen.md](docs/contracts-frozen.md). Canonical file pointers:

| Surface | File(s) |
|---------|---------|
| Env contract | `.env.example`, `docs/env-setup.md`, `lib/env.ts` |
| Supabase buckets + signed URL TTLs | `lib/clients/supabase.ts` |
| Supabase project ref | `ckhivfapdrqowgysrcsh` (BetterLabs org, ap-southeast-2) |
| DB schema | `supabase/migrations/0001_init.sql` |
| Generated DB types | `types/db.ts` |
| Tool schema registry | `lib/tools/schemas.ts` |
| Long-job event shape + jobs.status enum | `lib/tools/types.ts` |
| Canonical mock progress streams | `lib/fixtures/mock-events.ts` |
| Sample asset manifest | `lib/fixtures/sample-assets.ts` |
| System + sub-agent prompts | `prompts/*.ts` |
| SDK client singletons | `lib/clients/{openai,replicate,supabase,trigger}.ts` |
| Trigger.dev bootstrap | `trigger.config.ts`, `trigger/hello.ts`, `app/api/hello-trigger/route.ts` |

Validation that the freeze holds (run in CI + locally):

- `pnpm typecheck`
- `pnpm lint`
- `pnpm test` — runs `lib/tools/schemas.test.ts` (asserts PRD §E.2 coverage) and `lib/fixtures/mock-events.test.ts` (asserts event shape + terminal state).

Changing any contract above requires an explicit handoff note citing affected
tracks before editing. The setup agent remains on call for freeze thaws only.

## 11. Success condition for the workflow itself

The workflow is working if:

- one setup agent can freeze the interfaces cleanly
- specialist agents can work in parallel without constant collision
- handoffs are enough to keep context intact
- the team reaches the Week 3 recolor gate without re-architecting the execution model

If not, simplify. The workflow should serve the prototype, not become the prototype.
