# VideoCursor prototype

Chat-driven video-editing copilot. Prototype scope lives in [PRD.md](PRD.md); the
execution plan lives in [TASKS.md](TASKS.md); the agent workflow lives in
[AGENT_WORKFLOW.md](AGENT_WORKFLOW.md). Frozen shared contracts for parallel
specialist agents are documented in [docs/contracts-frozen.md](docs/contracts-frozen.md).

## Status (2026-04-24)

All 11 Phase-1 tracks complete and merged — ORC, DB, FE, INTEL, MASK, SG, GEN, LORA, DET, VER, KARD. 847+ tests passing.

- **Working end-to-end live:** `generate_video` (Wan 2.2, 5s clip in ~50s, ~$0.17).
- **KARD `edit_region`:** pipeline runs all stages (mask → keyframe → propagate → verify → composite), currently using `wan-video/wan-2.7-videoedit` as the MVP propagation backend (prompt-only, global edit). Regional `ali-vilab/vace` is not deployed on Replicate; the mask + anchor + CFG plumbing is kept for a future regional swap.
- **Deterministic tools:** all 11 (`trim`, `change_speed`, `concat`, `split`, `add_captions`, `add_text_overlay`, `add_music`, `add_sfx`, `color_grade`, `change_aspect_ratio`, `export_video`) wired through Trigger.dev + ffmpeg.
- **UI:** three-region chat + player + version tree. Upload, generate modal, export, reliability dashboard at `/admin/reliability`. Chat persists to localStorage; auto-reloads on job completion.
- **Pending:** live Week-3 recolor gate (50-clip run). Script at `scripts/gates/week3-recolor.ts`, use `--video-id <seeded-id>` to route all clips through one real video row.

## Running locally

1. `pnpm dev` — Next.js at http://localhost:3000
2. `pnpm trigger:dev` — Trigger.dev worker for long jobs (generation, KARD, DET). Loads `.env.local` automatically.

## Pipeline

User types in chat → video edit lands in version tree. Stages:

### 1. Chat → orchestrator
- Browser posts to `/api/chat` with `{project_id, video_id, messages}`
- GPT-4o reads PRD system prompt + current video context (`prompts/system.ts`)
- GPT picks tool (`edit_region`, `generate_video`, `trim`, etc.) from the frozen registry (`lib/tools/schemas.ts`)

### 2. Dispatcher (`lib/tools/dispatch.ts`)
- Validates tool args via zod
- Auto-injects valid `video_id` if GPT hallucinates a bad one (`lib/chat/loop.ts`)
- Inserts `jobs` row, emits `started` event
- Branches by tool class:
  - **Deterministic** (trim, captions, etc.) → runs inline
  - **Long** (generate_video, edit_region, restyle) → enqueues a Trigger.dev task

### 3. Trigger.dev worker (long jobs)
- Picks up task, runs the registered `LongToolHandler` (`lib/tools/handlers.ts`)
- Emits stage events → `jobs.stage_logs_json` + Supabase Realtime broadcast on `jobChannel(job_id)`

### 4. KARD `edit_region` (the big one — `lib/kard/edit-region.ts`)

```
intent (GPT-4o-mini)         → {edit_class, object_description, instruction, preserve, ...}
shot-select (GPT-4o vision)  → shots containing the object
masking                      → Florence-2 → SAM2 → RobustVideoMatting (regional alpha matte)
scene_graph (if insert/bg)   → Depth-Any-Video + GPT-4o scene reasoning
keyframe_edit                → Flux Kontext edits anchor frame + GPT verifier (soft-pass on empty)
propagating                  → wan-2.7-videoedit (MVP global-edit)
                               [regional ali-vilab/vace plumbing kept in code for future swap]
verifying                    → GPT-4o scores propagation 1-5
retrying                     → reseed + retry, or targeted frame resample if ENABLE_TARGETED_RESAMPLE
compositing                  → [MVP: use propagated output as-is; regional alphamerge disabled]
downloading                  → upload to Supabase videos/ bucket, create child videos row
```

Feature flags (`lib/kard/flags.ts`): `ENABLE_LORA`, `ENABLE_FREEINIT`, `ENABLE_MASKED_CFG`, `ENABLE_TARGETED_RESAMPLE`.

### 5. Frontend gets updates
- SSE stream from `/api/chat` pushes `job` events → chat UI
- Supabase Realtime channel per `job_id` pushes stage events independently (`components/chat/use-job-realtime.ts`)
- On `completed` event → `window.location.reload()`
- Version tree + player re-render from the RSC with the new child video
- Chat state persists to localStorage across reloads

### Key infra
- **Supabase**: `projects`, `videos`, `masks`, `scene_graphs`, `loras`, `messages`, `jobs`, `eval_runs` + Realtime + Storage buckets (`videos/`, `masks/`, `thumbs/`, `audio/`, `exports/`, `fixtures/`)
- **Replicate**: Florence-2, SAM2, RVM, Flux Kontext, Wan 2.2 / 2.7, Kling, Veo
- **OpenAI**: GPT-5.4 (orchestrator + verifiers + scene reasoning + describe_video), GPT-4o-mini (intent/shot-select), Whisper (transcribe). `OPENAI_CHAT_MODEL` env var overrides the orchestrator default.
- **Trigger.dev**: long-job queue for generation + KARD (`trigger/long-job.ts`)

## Prerequisites

- Node.js 22+ (scaffolded on Node 24)
- pnpm 10+ (`corepack enable pnpm`)
- Supabase project (`ckhivfapdrqowgysrcsh` — BetterLabs org, ap-southeast-2)
- Active accounts on OpenAI, Replicate, Trigger.dev

## Getting started

```
pnpm install
cp .env.example .env.local   # then fill in every key per docs/env-setup.md
pnpm smoke:clients            # confirms OpenAI + Replicate + Supabase + Trigger.dev keys work
pnpm dev                      # http://localhost:3000
```

## Useful scripts

- `pnpm dev` — Next.js dev server
- `pnpm build` — production build
- `pnpm typecheck` — `tsc --noEmit`
- `pnpm lint` — eslint
- `pnpm test` — vitest run (tool registry + fixtures coverage)
- `pnpm smoke:clients` — one-op probe per SDK client
- `pnpm gen:db-types <project-ref>` — regenerate `types/db.ts`

## Repo layout

```
app/                 Next.js app router (FE agent owns non-API routes)
  api/               API routes (ORC agent owns /api/chat + dispatcher)
  api/health/        Lightweight health probe (INF-7)
  api/hello-trigger/ Bootstrap route that fires trigger/hello.ts (INF-4)
components/          shadcn/ui components (FE)
lib/
  clients/           OpenAI / Replicate / Supabase / Trigger.dev singletons
  env.ts             Zod-validated env loader
  log.ts             Pino logger (requestId scoping)
  tools/             Tool schema registry + event types (ORC-1 frozen surface)
  fixtures/          Canonical mock streams + sample asset manifest (SETUP-2)
prompts/             System + sub-agent prompts (ORC-5 seed)
supabase/migrations/ SQL migrations
trigger/             Trigger.dev tasks (DET, INTEL, MASK, KARD, etc.)
types/db.ts          Generated Supabase types
scripts/             Smoke probes + type-regeneration utilities
docs/                Env setup, contracts freeze, future eval docs
```

## Agent entry points

Read [AGENT_WORKFLOW.md](AGENT_WORKFLOW.md) first. For specialists starting
parallel work after SETUP-3:

1. Pick your track from [TASKS.md](TASKS.md).
2. Create a named worktree (`wt-<track>`).
3. Do not edit files inside a frozen contract surface without a handoff note.
4. Emit every long-job stage as a `LongJobMessage` (`lib/tools/types.ts`) and
   append to `jobs.stage_logs_json`. Silent transitions are banned.
