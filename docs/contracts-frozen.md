# Contracts frozen at SETUP-3 (2026-04-23)

This file is the authoritative snapshot of every shared contract surface specialist
agents may depend on. After SETUP-3, changing any of these requires an explicit
handoff note per `AGENT_WORKFLOW.md` §3.

## 1. Env var names — `.env.example`

```
OPENAI_API_KEY
REPLICATE_API_TOKEN
NEXT_PUBLIC_SUPABASE_URL
NEXT_PUBLIC_SUPABASE_ANON_KEY
SUPABASE_SERVICE_ROLE_KEY
TRIGGER_SECRET_KEY
TRIGGER_PROJECT_ID
SENTRY_DSN                 (optional)
ENABLE_LORA                (feature flag)
ENABLE_FREEINIT            (feature flag)
ENABLE_MASKED_CFG          (feature flag)
ENABLE_TARGETED_RESAMPLE   (feature flag)
RUN_LIVE                   (0/1 — gates live-API integration tests)
```

PRD Appendix D named `SUPABASE_URL` + `SUPABASE_ANON_KEY`. We renamed both to the
`NEXT_PUBLIC_*` form because Next.js requires that prefix for anything the browser
reads (needed for Supabase Realtime subscriptions).

## 2. Supabase storage buckets — `lib/clients/supabase.ts`

All private. Every URL used client-side MUST be a signed URL.

| Bucket | Purpose | Notes |
|--------|---------|-------|
| `videos` | Source + generated MP4s | Per-version versions; keyed by `videos.id` |
| `thumbs` | Keyframe thumbnails | Emitted by `scene_detect` + generation handlers |
| `masks` | SAM2 / Florence-2 outputs | PNG sequences or mask videos |
| `exports` | Export-video outputs | 24h signed URL TTL |
| `audio` | Royalty-free music + SFX | Seeded by DET agent |
| `evals` | Frozen eval clips | `evals/manifest.json` is source of truth |
| `depth` | Stage 3.5 depth maps | Added for SG track |
| `fixtures` | Mock assets for SETUP-2 mock runs | Uses `supabase://fixtures/...` URIs |

Signed-URL TTL constants live in `lib/clients/supabase.ts#SIGNED_URL_TTL_SECONDS`:

- `playback`: 3600 s
- `exports`: 86 400 s
- `fixtures`: 604 800 s

## 3. DB schema + generated types

Authoritative SQL: `supabase/migrations/0001_init.sql`.

Tables: `projects`, `videos`, `masks`, `scene_graphs`, `loras`, `messages`, `jobs`, `eval_runs`.

Generated types: `types/db.ts`. Regenerate after every migration with
`pnpm gen:db-types <project-ref>` or the Supabase MCP `generate_typescript_types`
tool.

PRD §7 differences that other agents should know:

- `videos.storage_key` added so handlers round-trip between Supabase Storage paths
  and signed URLs without re-hashing.
- `masks.prompt_hash` + composite index supports MASK-6 caching.
- `scene_graphs` added for SG track (PRD §5 Stage 3.5).
- `loras` added for LORA track; includes `status` and `training_seconds`.
- `jobs.status` enumerated in a CHECK constraint that includes every stage name
  plus the top-level lifecycle values. Fine-grained per-stage history stays in
  `stage_logs_json` as an array of `LongJobMessage` blobs.
- `jobs.trigger_run_id` + `output_video_id` + `cogs_usd` added.
- `eval_runs` added for EVAL track.
- The Supabase Realtime publication includes `public.jobs` so FE can subscribe
  to the `job:{id}` channel.

## 4. Tool schema registry

Authoritative file: `lib/tools/schemas.ts`.

Every tool from PRD §E.2 is registered with:

- `name` (OpenAI function name)
- `class` (`intelligence` | `deterministic` | `generation` | `kard_editing`)
- `latency` (string budget — used by ORC for planning messages)
- `description` (verbatim from PRD)
- `error_modes` (surfaced to ORC-7 playbook)
- `streaming` (only on long-running tools)
- `input` (zod schema — compile-time typed + runtime validated)

Rendering helper: `toOpenAIToolSchemas()` produces `{type: "function", function: {name, description, parameters}}[]` suitable for OpenAI tool-use.

## 5. Long-job event shape — `lib/tools/types.ts`

```ts
type LongJobMessage = {
  job_id: string;
  tool_name: string;
  event: "started" | "stage" | "progress" | "completed" | "failed" | "retrying";
  stage?: string;
  pct?: number;
  message?: string;
  payload?: Record<string, unknown>;
  ts?: string; // ISO 8601
};
```

FE channel naming: `jobChannel(jobId)` → `"job:<uuid>"`. Subscribers receive
`LongJobMessage` rows in `jobs.stage_logs_json` via Supabase Realtime.

## 6. `jobs.status` + `stage_logs_json` conventions

- `status` is updated on every stage transition. Terminal states are `succeeded`
  and `failed`.
- `stage_logs_json` is append-only — handlers push `LongJobMessage` entries.
- Every handler MUST emit `started`, at least one `stage`, then `completed` or
  `failed`. Silent transitions are banned (TASKS Conventions).

## 7. Mock fixtures + canonical progress streams — `lib/fixtures/*`

- `lib/fixtures/mock-events.ts` exports five canonical streams:
  - `MOCK_GENERATE_VIDEO`
  - `MOCK_EDIT_REGION_RECOLOR`
  - `MOCK_EDIT_REGION_RETRY`
  - `MOCK_EDIT_REGION_INSERT`
  - `MOCK_EDIT_REGION_FAIL`
- `replayMockStream(stream)` yields events at the declared cadence.
- `lib/fixtures/sample-assets.ts` names the sample clips FE should point at
  (under the `fixtures` storage bucket).
- Tests in `lib/fixtures/mock-events.test.ts` enforce: every event has a
  declared `LongJobEvent`, carries `tool_name` + `job_id`, and streams
  terminate with `completed` or `failed`.

FE + ORC agents MUST consume these streams for mock flows. Inventing a new
stream shape is an explicit handoff.

## 8. Freeze owner + change process

- **Owner until freeze thaws:** setup agent (Phase 0 worktree `wt-setup`).
- **After SETUP-3:** any contract change requires an explicit handoff note
  citing the file, the reason, and the downstream tracks affected. See
  `AGENT_WORKFLOW.md` §8 Ask-first rules.

Freeze set on 2026-04-23.
