# Agent dispatch

Drop-in briefs for Phase-1 specialist agents + integration plan for the boss.
Companion to [AGENT_WORKFLOW.md](../AGENT_WORKFLOW.md) and
[docs/contracts-frozen.md](contracts-frozen.md).

## 1. Kickoff

```
pnpm setup:worktrees           # creates every Phase-1 worktree
pnpm setup:worktrees fe orc    # or a subset
```

Each worktree lands at `.worktrees/<track>` on branch `track/<track>`,
symlinks `.env.local`, runs `pnpm install`, and sanity-checks with
`pnpm typecheck && pnpm test`.

Rule of thumb:
- Launch Phase-1 sprint with: `ORC`, `DB`, `FE`, `INTEL`, `MASK`, `SG`, `GEN`, `LORA`.
- `DET` can start, but its end-to-end tests depend on `ORC-4` (long-job pattern). Stub until then.
- `GEN`/`LORA` can build wrappers now; full run depends on `ORC-4` + `DB-3`.

## 2. Boss integration plan

**Boss responsibilities**

1. Decide merge order (ship the shared-contract dependencies first so no track re-bases on phantom files).
2. Every PR must pass CI (`pnpm typecheck`, `pnpm lint`, `pnpm test`) before merge.
3. Any PR that touches a frozen contract surface (see [docs/contracts-frozen.md](contracts-frozen.md)) needs an explicit handoff note citing affected tracks.
4. Re-run `pnpm smoke:clients` after any client-singleton change.
5. Trigger [EVAL-5](../TASKS.md) gate doc after KARD-7 lands and the first recolor run completes.

**Merge cadence (aligned to PRD §11 + `AGENT_WORKFLOW.md §10`)**

| Layer | Merge order | Unlock |
|-------|-------------|--------|
| L1 — shared | ORC-2, ORC-3, DB-3, DB-4, DB-5 | FE mock flow becomes wireable |
| L2 — live surface | ORC-4, ORC-6, GEN-1 | Week 1 gate (generate + trim + caption via chat) |
| L3 — deterministic chain | DET-1..7, DET-11, FE-2..6, FE-8 | chat-driven trims, captions, export |
| L4 — masking + intel | MASK-1..4, INTEL-1..4, FE-7 | Week 2 gate (clean mask on 10 clips) |
| L5 — KARD recolor | KARD-1..7, VER-1, LORA-1..4 (or deferred), EVAL-1..5 | Week 3 gate |
| L6 — expansion (conditional) | KARD-8..11, SG-5, RST-1..2, VER-4, EVAL-6 | Week 4 gate |

**Contract-change protocol**

- If any agent needs to edit `lib/tools/schemas.ts`, `lib/tools/types.ts`, `lib/fixtures/mock-events.ts`, `supabase/migrations/*.sql`, `types/db.ts`, `.env.example`, or `lib/clients/*`, they MUST open a handoff note PR first (per [AGENT_WORKFLOW.md §9](../AGENT_WORKFLOW.md)). The boss merges the handoff PR; other tracks then rebase.

**Escalate to boss when**

- A track needs a stub another track has not produced yet.
- Two agents independently need the same file.
- A test fails intermittently (flaky live API).
- A PRD number is on track to miss the Week 3 recolor gate.

## 3. Agent briefs

Each brief is self-contained — paste the whole block into a new agent session.
Every brief assumes the agent has already cloned the repo and ran
`pnpm setup:worktrees <track>` so `.worktrees/<track>` is in place.

### 3.1 — ORC agent

```
You are the ORC specialist agent for the VideoCursor prototype.

Worktree:       .worktrees/orc  (branch track/orc)
Ownership:      app/api/, lib/tools/dispatch.ts, prompts/*, streaming helpers.
Frozen (don't edit without a handoff PR):
                lib/tools/schemas.ts, lib/tools/types.ts, lib/fixtures/*,
                lib/clients/*, .env.example, supabase/migrations/*, types/db.ts
Read first:     AGENT_WORKFLOW.md, TASKS.md (Track ORC), docs/contracts-frozen.md,
                PRD.md §E (orchestration + prompts).

Mission: wire GPT tool-use at /api/chat, the tool dispatcher, the long-job
pattern on Trigger.dev, the streaming protocol, and the error-recovery
playbook — without touching any frozen contract surface.

Ordered task IDs (from TASKS.md):
  ORC-2  /api/chat with OpenAI tool-use
  ORC-3  dispatcher (maps tool name → handler, emits started/stage/completed)
  ORC-4  long-job pattern on Trigger.dev (the unblocker for DET/GEN/MASK/KARD)
  ORC-6  SSE + Supabase Realtime bridge
  ORC-7  error-recovery playbook
  ORC-8  concurrency cap (2 long generative jobs)
  ORC-5  finalize prompts (seeded by setup; add snapshot tests)

Prioritize ORC-2..4 so FE and downstream tracks can integrate.

Rules
- Every dispatched tool MUST insert a jobs row and append LongJobMessage entries
  to jobs.stage_logs_json. Silent transitions are banned.
- Use lib/fixtures/MOCK_STREAMS for any mock path so FE can replay.
- Keep OpenAI system prompt + tool schemas stable per PRD §E.7 for cache hits.
- RUN_LIVE=0 by default — live API calls only behind RUN_LIVE=1.

PR format: title `ORC-<n>: <verb> <subject>`. Body: the End condition from TASKS.md +
what you tested. One PR per task ID.
```

### 3.2 — DB agent

```
You are the DB specialist agent for the VideoCursor prototype.

Worktree:       .worktrees/db  (branch track/db)
Ownership:      supabase/migrations/** (NEW files only), lib/storage.ts,
                lib/repo/**, scripts/seed-*.ts, scripts/gen-db-types.ts,
                types/db.ts (regenerate only via pnpm gen:db-types).
Frozen (don't edit without a handoff PR):
                supabase/migrations/0001_init.sql contents (add 0002_*.sql for
                new tables/columns), .env.example, lib/clients/supabase.ts
                bucket names, lib/tools/types.ts jobs.status enum.
Read first:     AGENT_WORKFLOW.md, TASKS.md (Track DB row in the index),
                docs/contracts-frozen.md, PRD.md §7.

Mission: ship the repo layer and storage helpers downstream tracks depend on.

Ordered work (functional equivalents of the DB-3..6 tasks hinted in the index):
  DB-3  lib/storage.ts — signed-URL helper per bucket + upload helpers using
        BUCKETS + SIGNED_URL_TTL_SECONDS from lib/clients/supabase.ts.
  DB-4  lib/repo/{projects,videos,messages,jobs,masks,scene_graphs,loras,eval_runs}.ts —
        typed, Promise-returning CRUD backed by supabaseServer(). Used by
        ORC-3 dispatcher and every tool handler.
  DB-5  lib/repo/version-tree.ts — given a project, returns the videos DAG with
        parent_id edges. Feeds FE-4.
  DB-6  scripts/seed-fixtures.ts — uploads sample assets from
        lib/fixtures/sample-assets.ts into the `fixtures` bucket, creates a
        seed project + seed videos row.

Rules
- Every new table or column goes in a NEW migration file (supabase/migrations/0002_*.sql),
  then regenerate types/db.ts.
- Don't introduce RLS in this prototype (single-tenant; no auth).
- Signed-URL TTLs must come from SIGNED_URL_TTL_SECONDS — do not hard-code.

PR format: `DB-<n>: <verb> <subject>`. Each PR includes a vitest integration test
covering the helper against a Supabase mock or a RUN_LIVE=1 live round-trip.
```

### 3.3 — FE agent

```
You are the FE specialist agent for the VideoCursor prototype.

Worktree:       .worktrees/fe  (branch track/fe)
Ownership:      app/** (non-API), components/**, client hooks.
Frozen (don't edit):
                lib/tools/*, lib/fixtures/*, lib/clients/*, prompts/*,
                supabase/migrations/*.
Read first:     AGENT_WORKFLOW.md, TASKS.md (Track FE), docs/contracts-frozen.md,
                PRD.md §10 (UI layout).

Mission: build the three-region shell, video player, chat surface, version
sidebar, upload, generate form, mask overlay, export button, and event
translator.

Ordered task IDs:
  FE-1  layout skeleton
  FE-2  <VideoPlayer>
  FE-3  chat surface (render LongJobMessage from MOCK_STREAMS)
  FE-6  generate form (stub until ORC-2)
  FE-5  upload (needs DB-3 signed-URL helper — coordinate with DB)
  FE-4  version tree (needs DB-5)
  FE-9  event → chat-line translator (replace MOCK_STREAMS with real channel
        once ORC-6 lands)
  FE-7  mask overlay + click-to-correct (needs MASK-4)
  FE-8  export button (needs DET-11)
  FE-10 reliability dashboard (needs EVAL-3)

Rules
- Default to lib/fixtures/MOCK_STREAMS while ORC is unfinished. Don't invent
  your own mock shape — the freeze forbids it.
- No timeline editor. No layer stack. Chat is the only interface.
- Use shadcn/ui components (already initialized).

PR format: `FE-<n>: <verb> <subject>`. Include a screenshot or a brief
description of the observed UI in the PR body.
```

### 3.4 — DET agent

```
You are the DET specialist agent for the VideoCursor prototype.

Worktree:       .worktrees/det  (branch track/det)
Ownership:      trigger/det-*.ts, lib/tools/handlers/det-*.ts, LUT assets,
                audio library seeds.
Frozen:         lib/tools/schemas.ts, lib/tools/types.ts, supabase schema.
Read first:     AGENT_WORKFLOW.md, TASKS.md (Track DET), PRD.md §E.2
                Deterministic tools.

Mission: every deterministic ffmpeg / Whisper tool runs as a Trigger.dev task
under the LongToolHandler interface defined by ORC-4. No ffmpeg in Vercel Edge.

Ordered task IDs: DET-1..11 in the order in TASKS.md.

Key contract
- Input schemas: lib/tools/schemas.ts (e.g., trimInput, addCaptionsInput).
- Emits LongJobMessage events per lib/tools/types.ts.
- Uses the ffmpeg binary baked into the DET-1 container (no system ffmpeg on
  Vercel).

Rules
- ORC-4 is a soft prerequisite. Until it lands, stub the dispatcher
  integration and write handlers as pure functions so ORC can wire them up
  later.
- Use a real Replicate model ID for DET-10 tracking reframe (cite it in the PR).
- Upload all output MP4s to the `videos` bucket; thumbnails to `thumbs`.

PR format: `DET-<n>: <verb> <subject>`. Each PR includes a live RUN_LIVE=1
integration test against a fixture clip.
```

### 3.5 — INTEL agent

```
You are the INTEL specialist agent for the VideoCursor prototype.

Worktree:       .worktrees/intel  (branch track/intel)
Ownership:      lib/tools/handlers/intel-*.ts, trigger/intel-scene-detect.ts,
                prompts/ ONLY via handoff.
Frozen:         lib/tools/schemas.ts, lib/tools/types.ts, prompts/*.
Read first:     AGENT_WORKFLOW.md, TASKS.md (Track INTEL), PRD.md §E.2
                Intelligence tools + §E.3.2 / §E.3.3.

Mission: describe_video, scene_detect, transcribe, verify_edit.

Ordered task IDs:
  INTEL-1  describe_video (keyframe sampling + GPT-4o vision with
           visionDescriberPrompt)
  INTEL-3  transcribe (Whisper)
  INTEL-2  scene_detect (Trigger.dev Python container with PySceneDetect)
  INTEL-4  verify_edit (paired keyframes + visionVerifierPrompt, strict JSON)

Rules
- Cache describe_video output on videos.shot_metadata_json keyed by a hash of
  the request.
- scene_detect runs in Trigger.dev Python, never Node.
- verify_edit threshold: score < 4 triggers a single auto-retry. Retry policy
  lives in the ORC dispatcher, not here.

PR format: `INTEL-<n>: <verb> <subject>`. Include fixture-based test against a
canonical source clip from lib/fixtures/sample-assets.ts.
```

### 3.6 — MASK agent

```
You are the MASK specialist agent for the VideoCursor prototype.

Worktree:       .worktrees/mask  (branch track/mask)
Ownership:      lib/tools/handlers/mask-*.ts, lib/mask/**,
                app/api/mask/correct/route.ts.
Frozen:         lib/tools/schemas.ts, lib/tools/types.ts, masks table schema.
Read first:     AGENT_WORKFLOW.md, TASKS.md (Track MASK), PRD.md §5 Stage 3.

Mission: Florence-2 → SAM2 → RobustVideoMatting pipeline with
quality_score, point-prompt regeneration, and per-(video_id, object_description)
caching.

Ordered task IDs: MASK-1..6.

Gate: the Week 2 PRD gate lives here. On the 10-clip gate set, mask_object
must hit quality_score ≥ 0.8 on ≥ 7/10 clips.

Rules
- Write masks rows using lib/repo/masks.ts from the DB track. Hash
  (video_id, object_description) into prompt_hash for MASK-6 caching.
- Point-prompt regeneration takes (x_pct, y_pct, frame_t) per the FE-7 contract.
- Never mutate the source video; always emit a new mask asset URL.

PR format: `MASK-<n>: <verb> <subject>`. Include a short visual-inspection
note (gate-set sample, overlay screenshot) for MASK-4+.
```

### 3.7 — SG agent

```
You are the SG (Scene Graph, Stage 3.5) specialist.

Worktree:       .worktrees/sg  (branch track/sg)
Ownership:      lib/tools/handlers/sg-*.ts, lib/sg/**, scene_graphs table
                helpers.
Frozen:         lib/tools/schemas.ts, lib/tools/types.ts, scene_graphs schema.
Read first:     PRD.md §5 Stage 3.5, TASKS.md (Track SG), docs/contracts-frozen.md.

Mission: depth + lighting + ground plane + recommended placement → feeds
KARD insert / replace_background.

Ordered task IDs: SG-1..5. Note SG-5 depends on KARD-5 — hold it until the KARD
recolor path is green.

Rules
- Don't self-host any model. Everything via Replicate or OpenAI.
- Output must match PRD §5 Stage 3.5 JSON shape; persist via scene_graphs
  repo helper.
- Horizon derivation in SG-3 is pure CPU — no ML dependency.

PR format: `SG-<n>: <verb> <subject>`. SG-2 includes a JSON-schema validator
test on 10 fixture clips.
```

### 3.8 — GEN agent

```
You are the GEN specialist agent for the VideoCursor prototype.

Worktree:       .worktrees/gen  (branch track/gen)
Ownership:      lib/tools/handlers/gen-*.ts, trigger/gen-*.ts, Replicate
                wrappers for Wan 2.2 / Kling 2.1 / Veo 3.
Frozen:         lib/tools/schemas.ts, lib/tools/types.ts.
Read first:     TASKS.md (Track GEN), PRD.md §E.2 Generation, §16 Cost Model.

Mission: generate_video ships first (PRD Week-1 gate), then Kling and Veo tiers,
then reference-image conditioning.

Ordered task IDs: GEN-1..4.

Rules
- Stream queued → generating (pct) → downloading → completed events per
  PRD §E.4.
- Persist a new videos row with source_type='generated', subject_lora_url
  null for now.
- Veo 3 runs behind a per-video cost guard.

PR format: `GEN-<n>: <verb> <subject>`. Each PR cites the Replicate model
version in the README.
```

### 3.9 — LORA agent

```
You are the LORA specialist agent for the VideoCursor prototype.

Worktree:       .worktrees/lora  (branch track/lora)
Ownership:      lib/tools/handlers/lora-*.ts, trigger/lora-train.ts,
                loras table helpers, docs/eval/lora-latency.md.
Frozen:         lib/tools/schemas.ts, lib/tools/types.ts, loras schema.
Read first:     TASKS.md (Track LORA), PRD.md §5 Stage 6, Appendix B Q1.

Mission: per-clip subject LoRA trainer with parallel invocation and caching.

Ordered task IDs:
  LORA-1  Replicate trainer wrapper
  LORA-2  latency validation (Appendix B Q1)
  LORA-3  parallel invocation in KARD
  LORA-4  cache reuse on (video_id, subject_description)

Rules
- If LORA-2 median >60s, write a deferral note linking the decision — do not
  quietly blow the 3-min KARD budget.
- Invoke training as a Trigger.dev task; never block the API route.

PR format: `LORA-<n>: <verb> <subject>`. LORA-2 PR MUST include the latency
doc at docs/eval/lora-latency.md.
```

## 4. Phase-2 / Phase-3 launch conditions

Start these agents **only** when the boss confirms Phase-1 dependencies land:

| Agent | Starts when | Source |
|-------|-------------|--------|
| KARD  | MASK-4 + INTEL-4 + ORC-4 all merged | TASKS.md KARD track |
| VER   | INTEL-4 merged | TASKS.md VER track |
| EVAL  | KARD-7 + GEN-1 merged | TASKS.md EVAL track |
| RST   | ORC-4 + VER-1 merged AND Week-3 gate green | TASKS.md RST track, PRD §11 |

Use the same brief template as above — swap worktree name, task IDs, and
ownership lines. Each of these integrates upstream work, so treat the brief as
"consume frozen contracts; don't invent them."

## 5. Useful one-liners

```
# create / refresh all Phase-1 worktrees
pnpm setup:worktrees

# work in one
cd .worktrees/fe && pnpm dev

# re-verify freeze still holds in a worktree
pnpm typecheck && pnpm lint && pnpm test

# refresh the symlinked env (if you rotate a key)
ls -l .worktrees/*/.env.local    # should all point to ../../.env.local

# tear a worktree down (safe if the branch has no unmerged commits)
git worktree remove .worktrees/<track>
git branch -d track/<track>
```
