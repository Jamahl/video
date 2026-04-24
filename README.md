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
