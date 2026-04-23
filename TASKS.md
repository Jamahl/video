# VideoCursor Prototype — Engineering Task List

Derived from PRD.md. Organized into **parallel tracks**. Each track is a column of work one engineer can own; within a track, tasks are ordered.

Every task has:
- **Start:** the precondition / what exists before you begin
- **End:** the verifiable artifact or check that proves it is done
- **Depends on:** cross-track prerequisites (by task ID)

Task IDs: `T<track>-<n>` (e.g. `INF-1`, `KARD-3`). Cite these in PRs.

## Agent execution model (read first)

This task list is designed for **one setup agent first**, followed by several specialist agents working in parallel. Read `AGENT_WORKFLOW.md` before starting any track work.

### Setup agent first

The setup agent goes first and owns every shared contract surface that other agents will depend on. No specialist agent should edit shared contracts until `SETUP-3` is complete.

After `SETUP-3`, every agent working in parallel should use its own named git worktree. See `AGENT_WORKFLOW.md` for the recommended worktree names.

Shared contract surfaces:
- `.env.example` and env var names
- Supabase bucket names and signed-URL contract
- Initial DB schema and generated `types/db.ts`
- `lib/tools/schemas.ts`
- Long-job event shape from PRD §E.4
- `jobs.status` and `jobs.stage_logs_json` conventions
- Mock fixture assets and the canonical mock progress stream used by FE / ORC

### Core proof path

The prototype thesis is proven by this path, in order:
1. `generate_video` works through chat
2. deterministic tools work through chat
3. clean masking works on the Week 2 gate set
4. `edit_region` recolor hits the Week 3 reliability gate

`insert_object`, `replace_background`, `restyle`, deeper Scene Graph work, and targeted resampling are **expansion tracks**. They only matter after the recolor gate is green.

---

## Track index

| Track | Owner focus | Can start | Main deliverables |
|-------|-------------|-----------|-------------------|
| **SETUP** — Shared contracts & agent workflow | Lead engineer / setup agent | Day 1 | Ownership map, mock fixtures, frozen shared contracts for parallel execution ✅ done |
| **INF** — Infrastructure & environment | DevOps / full-stack | Day 1 | Vercel + Supabase + Trigger.dev + Replicate + OpenAI wired, env loaded, CI green — ✅ INF-1..5, INF-7 done; ⏭️ INF-6 deferred |
| **DB** — Data model & storage | Backend | After INF-2 | Schema migrated, storage buckets, signed URLs, row-level helpers — ✅ DB-1/DB-2 schema + 8 buckets + `types/db.ts`; ✅ DB-3 `lib/storage.ts` signed-URL + upload helpers (branch `track/db` commit `89d62a9`); ✅ DB-4 typed CRUD per table under `lib/repo/` (jobs, projects, videos, messages, masks, scene_graphs, loras, eval_runs) with shared in-memory test fake at `test/fake-supabase.ts`; ✅ DB-5 `lib/repo/version-tree.ts` (listAncestors / listDescendants / getVersionTree, cycle-safe, branch `track/db` commit `793c22a`); ✅ DB-6 `scripts/seed-fixtures.ts` + `pnpm seed:fixtures` (idempotent demo seeder, dry-run mode, commit `b5874ac`). Track complete pending merge. |
| **FE** — Frontend shell & chat UI | Frontend | After INF-1 + SETUP-2 | Next.js app, layout, video player, chat, version sidebar, mask overlay |
| **ORC** — Orchestrator & tool dispatch | Backend | After INF-3 + SETUP-3 | OpenAI tool-use loop, streaming protocol, job queue, error playbook |
| **DET** — Deterministic tools (ffmpeg + Whisper) | Backend | After INF-4 + DB-2 + ORC-4 | trim, speed, concat, split, captions, overlay, music, sfx, grade, aspect, export |
| **INTEL** — Intelligence tools | Backend | After INF-4 + DB-2 | describe_video, scene_detect, transcribe, verify_edit |
| **MASK** — Masking pipeline | ML engineer | After INF-3 + DB-2 + SETUP-3 | Florence-2 → SAM2 → RVM masking, quality score, mask-correction UI hook |
| **KARD** — KARD generative pipeline | ML engineer | After MASK-4 + INTEL-4 + ORC-4 | Keyframe edit + VACE propagate + verify + retry, end-to-end edit_region |
| **SG** — Scene Graph (Stage 3.5) | ML engineer | After INTEL-1 + SETUP-3 | Depth + GPT scene reasoning, JSON contract, feeds KARD insert/bg-replace |
| **GEN** — Generation (Wan/Kling/Veo) | ML engineer | After INF-3 + DB-2 + ORC-4 | generate_video tool with 3 tiers, streaming status |
| **RST** — Restyle (Aleph) | ML engineer | After ORC-4 | restyle tool, verify pass |
| **LORA** — Subject LoRA training | ML engineer | After DB-3 + SETUP-3 | Per-clip LoRA trainer, caching, parallel with mask stage |
| **VER** — Verification pipeline | ML engineer | After INTEL-4 | DINOv2 drift + GPT judge fusion, auto-retry trigger, targeted resample (KARD-8) |
| **EVAL** — Reliability eval harness | QA / ML | After GEN-1 + KARD-6 | Frozen 50–100 clip eval set, reliability dashboard, per-tool score tracking |

After `SETUP-3`, tracks `FE`, `DB`, `DET`, `INTEL`, `MASK`, `SG`, `GEN`, and `LORA` can progress largely independently inside their ownership boundaries. `ORC`, `KARD`, `RST`, `VER`, and `EVAL` integrate upstream work and should avoid changing frozen contracts unless the change is called out explicitly in the handoff.

---

## Track SETUP — Shared contracts & agent workflow

### SETUP-1 · Agent workflow + ownership map
- **Status:** ✅ done (commit `9f5ca40`) — `AGENT_WORKFLOW.md`.
- **Start:** empty repo.
- **Do:** Create `AGENT_WORKFLOW.md`. Define the setup agent, specialist agent roles, ownership boundaries, handoff template, and Always / Ask first / Never rules.
- **End:** `AGENT_WORKFLOW.md` is committed and the shared contract surfaces are explicitly listed.

### SETUP-2 · Mock fixtures + canonical progress stream
- **Status:** ✅ done (commit `9f5ca40`) — `lib/fixtures/mock-events.ts` (5 streams: generate, recolor, retry, insert, fail) + `lib/fixtures/sample-assets.ts` + test `lib/fixtures/mock-events.test.ts`.
- **Start:** INF-1, SETUP-1.
- **Do:** Define one canonical mock long-job event stream matching PRD §E.4 plus a sample asset / fixture strategy so FE and ORC can integrate without spending OpenAI / Replicate budget.
- **End:** FE can render a mock `generate_video` or `edit_region` run without talking to live model APIs.

### SETUP-3 · Shared contract freeze for parallel work
- **Status:** ✅ done (commit `9f5ca40`) — freeze declared in `AGENT_WORKFLOW.md §10.1` + `docs/contracts-frozen.md`.
- **Start:** INF-3, DB-2, ORC-1.
- **Do:** Freeze env var names, storage bucket names, initial DB schema + generated types, tool schema registry, long-job event shape, and job status / stage-log conventions. Record the freeze point in `AGENT_WORKFLOW.md`.
- **End:** Setup agent declares shared contracts frozen; specialist agents can parallelize without guessing interfaces.

---

## Track INF — Infrastructure & environment

### INF-1 · Initialize Next.js 15 repo
- **Status:** ✅ done (commit `9f5ca40`) — scaffolded on Next.js 16.2.4 (newer than PRD target), Tailwind 4, App Router, TS, shadcn/ui. `pnpm build` green.
- **Start:** empty repo.
- **Do:** `pnpm create next-app@latest` with App Router, TypeScript, Tailwind. Add `shadcn/ui`. Commit.
- **End:** `pnpm dev` serves a default page at localhost:3000; `pnpm build` succeeds.

### INF-2 · Provision third-party accounts + `.env.local`
- **Status:** ✅ done (commits `9f5ca40`, `35b5499`) — Supabase project `ckhivfapdrqowgysrcsh` created via MCP; `.env.example` + `.env.local` + `docs/env-setup.md`; `pnpm smoke:clients` 4/4 green (OpenAI / Replicate / Supabase REST / Trigger.dev whoami).
- **Start:** INF-1.
- **Do:** Create Supabase project (no Auth module). Create Replicate account, fund billing, set daily spend cap. Create Trigger.dev project (free tier). Confirm Vercel project. Populate all keys in `.env.local` per PRD §Appendix D. Add `.env.example` (empty values) for onboarding.
- **End:** `.env.example` committed; a checklist doc (`docs/env-setup.md`) confirms every key has been tested with a curl probe (OpenAI `/v1/models`, Replicate `/v1/account`, Supabase `/rest/v1/`).

### INF-3 · Wire SDK clients as typed singletons
- **Status:** ✅ done (commit `9f5ca40`) — `lib/clients/{openai,replicate,supabase,trigger}.ts` + `lib/env.ts` (zod-validated) + `scripts/smoke-clients.ts`. `server-only` guard on server-side clients.
- **Start:** INF-2.
- **Do:** Create `lib/clients/{openai,replicate,supabase,trigger}.ts`. Each exports a memoized client using env vars and throws at import time if missing. Add server-only guard.
- **End:** `pnpm typecheck` passes; a single `scripts/smoke-clients.ts` calls one trivial op on each (list models, whoami) and exits 0 on success.

### INF-4 · Trigger.dev project bootstrap
- **Status:** ✅ done (commit `9f5ca40`) — `@trigger.dev/sdk` v4 installed; `trigger.config.ts` + `trigger/hello.ts` + `app/api/hello-trigger/route.ts`. Dashboard run not yet fired end-to-end — needs `pnpm dlx trigger.dev@latest dev` running locally to verify the hello-world task lands in the dashboard.
- **Start:** INF-3.
- **Do:** Install `@trigger.dev/sdk`, create `trigger/` folder, deploy a hello-world task. Document local dev via `trigger dev`.
- **End:** A trigger task `trigger/hello.ts` runs from a Next.js API route and returns "ok" in the dashboard.

### INF-5 · CI pipeline (typecheck + lint + unit)
- **Status:** ✅ done (commit `9f5ca40`) — `.github/workflows/ci.yml` runs install → typecheck → lint → test with pnpm cache. Not yet exercised on a real PR (repo has no remote origin yet).
- **Start:** INF-1.
- **Do:** GitHub Actions workflow: install, typecheck, lint, unit test. Cache pnpm store. No e2e in CI yet.
- **End:** A no-op PR runs CI green in under 3 min.

### INF-6 · Vercel preview deployment
- **Status:** ⏭️ deferred — skipped until after freeze per user decision. Vercel team `betterlabs` exists; can link via Vercel MCP on demand.
- **Start:** INF-1, INF-2.
- **Do:** Link repo to Vercel project. Configure env vars. Enable preview deploys on every PR.
- **End:** A PR produces a reachable preview URL; the URL serves the homepage.

### INF-7 · Structured logging + error scaffold
- **Status:** ✅ done (commit `9f5ca40`) — `lib/log.ts` (pino + `withRequestId`), `app/api/health/route.ts` emits structured log + `x-request-id`, `app/error.tsx` error boundary. Sentry hook not wired (no-op behind `SENTRY_DSN` — belongs to a later polish pass).
- **Start:** INF-3.
- **Do:** Add `lib/log.ts` wrapper (pino or console JSON) with `requestId` context, plus an error-boundary route handler. Sentry hook behind `SENTRY_DSN` (no-op if unset).
- **End:** Hitting any API route emits a structured log with `requestId`; a forced throw lands in the error handler.

---

## Track FE — Frontend shell & chat UI

### FE-1 · Layout skeleton per PRD §10
- **Start:** INF-1.
- **Do:** Three-region layout: player top-left, versions sidebar right, chat bottom. shadcn components. Mobile ignored (desktop-only during prototype).
- **End:** Visual inspection on localhost: three regions visible, resize-stable at 1440 × 900.

### FE-2 · Video player component
- **Start:** FE-1.
- **Do:** `<VideoPlayer src>` using native `<video>` with custom controls (play/pause, scrub, time, fullscreen). Support mask overlay prop (transparent PNG sequence or SVG).
- **End:** Load any signed URL, scrub, no console errors; mask overlay toggles on a test clip.

### FE-3 · Chat surface component
- **Start:** FE-1.
- **Do:** Message list, input box, attach-image button, Enter to send, streaming text partials render incrementally. Events render as bullet-style progress lines using the canonical mock progress stream from `SETUP-2`.
- **End:** The shared mock stream renders 5 stage lines without layout shift.

### FE-4 · Version tree sidebar
- **Start:** FE-1, DB-5.
- **Do:** Renders version DAG, highlights current, supports click-to-load and right-click-to-compare. Compare-view splits player 50/50.
- **End:** Given seeded data, sidebar shows all versions; compare shows two players side-by-side synced on scrub.

### FE-5 · Upload / drop-zone
- **Start:** FE-1, DB-1.
- **Do:** Drag-drop + file picker for MP4/MOV. Uploads to Supabase Storage via signed-URL, creates `videos` row with `source_type='upload'`.
- **End:** Drop a 30 MB file, see progress to 100%, new video row in DB, player loads it.

### FE-6 · Generate form
- **Start:** FE-3.
- **Do:** "Generate" modal on new project: prompt, aspect, duration, tier (wan-2.2 / kling-2.1 / veo-3). Submits via chat input-style path to orchestrator (stubbed until ORC-2).
- **End:** Submitting fires an event to a stubbed `/api/chat` endpoint with the right payload shape.

### FE-7 · Mask overlay + one-click correction UI
- **Start:** FE-2, MASK-4.
- **Do:** When current video has a mask, render overlay. Click on player → sends `(x, y, t)` to mask regenerate endpoint. Show before/after mask swap.
- **End:** On a test clip with a known bad mask, click fixes it end-to-end.

### FE-8 · Export button
- **Start:** FE-1, DET-11.
- **Do:** Top-right button → calls `export_video` tool, polls/streams until download URL, triggers browser download.
- **End:** Clicking produces a downloaded MP4 matching current version.

### FE-9 · Streaming event → chat line translator
- **Start:** FE-3, ORC-6.
- **Do:** Client subscribes to Supabase Realtime channel `job:{id}`; events map 1:1 per PRD §E.4 table. Never fabricate a stage.
- **End:** Running a real `edit_region` job renders the exact stage sequence from the PRD example.

### FE-10 · Reliability dashboard page
- **Start:** EVAL-3.
- **Do:** `/admin/reliability` — table per tool per edit class with first-attempt %, post-retry %, verify_score histogram. Filter by eval-set tag.
- **End:** Page reads from eval tables; numbers round-trip with the eval harness.

---

## Track ORC — Orchestrator & tool dispatch

### ORC-1 · Tool schema registry
- **Status:** ✅ done (commit `9f5ca40`) — `lib/tools/schemas.ts` (20 tools, zod inputs, class/latency/error_modes/streaming metadata) + `lib/tools/types.ts` (LongJobMessage + JOB_STATUS + jobChannel). `toOpenAIToolSchemas()` renders the OpenAI tool-use list. `lib/tools/schemas.test.ts` asserts full PRD §E.2 coverage.
- **Start:** INF-3.
- **Do:** TypeScript file `lib/tools/schemas.ts` encoding every tool from PRD §E.2 as OpenAI tool-use function JSON. Include `latency`, `error_modes` in metadata.
- **End:** `pnpm typecheck`; a validation test asserts every PRD tool name is present.

### ORC-2 · `/api/chat` endpoint with OpenAI tool-use loop
- **Start:** ORC-1, DB-4.
- **Do:** POST accepts `{project_id, video_id, messages, attachments}`. Runs OpenAI with tool use, enabling prompt cache for system prompt + schemas. Dispatches tool calls to the dispatcher (ORC-3). Streams tokens + tool events via SSE.
- **End:** Curl sends a prompt, receives streamed tokens; calling a deterministic stub tool round-trips.

### ORC-3 · Tool dispatcher
- **Start:** ORC-1.
- **Do:** `lib/tools/dispatch.ts` maps tool name → handler implementation. Creates a `jobs` row, emits `started` event, invokes handler (sync for fast tools, async via Trigger.dev for long tools), streams events, writes `stage_logs_json`.
- **End:** Dispatching a fake `hello` tool writes a job row, streams `started` + `completed`, and marks the job `succeeded`.

### ORC-4 · Long-job pattern on Trigger.dev
- **Start:** ORC-3, INF-4.
- **Do:** Generic long-job task: accepts `{job_id, tool_name, params}`, runs handler, writes progress to DB, broadcasts to Supabase Realtime channel `job:{id}`. Handler plug-in interface `LongToolHandler`.
- **End:** A 60-second fake handler writes 6 stage updates that reach the FE via Realtime in order.

### ORC-5 · System prompt + sub-agent prompts
- **Status:** 🌱 seeded by setup (commit `9f5ca40`) — `prompts/{system,intent-structurer,vision-describer,vision-verifier,best-of-n-judge,clarifier}.ts` + `prompts/index.ts`. Each exports a typed template function. **Remaining for ORC agent:** snapshot test + any prompt tuning once the chat loop is wired.
- **Start:** ORC-1.
- **Do:** Move PRD §E.1 system prompt + §E.3.1–§E.3.5 sub-agent prompts into `prompts/`. Templating via tagged template literal; inject video metadata.
- **End:** A unit test renders each prompt with a fixture and matches a snapshot.

### ORC-6 · Streaming protocol (SSE/Realtime)
- **Start:** ORC-4, FE-3.
- **Do:** Standard event shape per PRD §E.4. SSE for initial token stream, Supabase Realtime for long-job progress. Reconnect on disconnect.
- **End:** Kill the browser mid-stream, reopen — FE reattaches to the live job and catches up.

### ORC-7 · Error-recovery playbook mapping
- **Start:** ORC-2, ORC-5.
- **Do:** Map each `error_mode` from PRD §E.5 to a GPT response template. Dispatcher converts tool errors → structured GPT input, never surfaces raw stack traces.
- **End:** Force each documented error; chat prints the exact playbook line.

### ORC-8 · Concurrency cap
- **Start:** ORC-3.
- **Do:** Enforce max 2 long generative jobs concurrent (prototype). Deterministic + intelligence tools not capped.
- **End:** Submitting 3 long jobs queues the 3rd; dashboard shows queue depth.

---

## Track DET — Deterministic tools (ffmpeg + Whisper)

All deterministic video / audio work runs in Trigger.dev for the prototype. Keep one runtime model: implement these as `LongToolHandler`s backed by Trigger.dev tasks, even when the underlying ffmpeg command is short.

### DET-1 · ffmpeg worker container (Trigger.dev)
- **Start:** INF-4.
- **Do:** Trigger.dev task with a minimal ffmpeg binary baked in (either via `@ffmpeg-installer/ffmpeg` or a custom build image). Exposes `runFfmpeg(args, inputs[], outputs[])`.
- **End:** A test task downloads a signed-URL clip, runs `-t 3 -c copy`, uploads result, returns new URL.

### DET-2 · `trim` tool
- **Start:** DET-1, DB-4, ORC-4.
- **Do:** Handler: download parent, `-ss start -to end -c copy`, upload, create child `videos` row with `parent_id`.
- **End:** Trimming a 10 s clip to 3–7 s yields a 4 s MP4 linked as a child version.

### DET-3 · `change_speed` tool
- **Start:** DET-1.
- **Do:** `atempo` for pitch preservation; fallback to `setpts` when `preserve_pitch=false`.
- **End:** 2× speed on 10 s clip yields 5 s MP4 with correct audio pitch.

### DET-4 · `concat` tool
- **Start:** DET-1.
- **Do:** Use concat demuxer; validate all inputs share aspect + codec, else error `codec_unsupported`.
- **End:** Concatenating 3 clips produces a contiguous MP4; mismatched codecs surface the documented error.

### DET-5 · `split` tool
- **Start:** DET-1.
- **Do:** For each split point, emit a child `videos` row.
- **End:** Splitting at 2 timestamps produces 3 child videos with correct durations.

### DET-6 · `transcribe` + `add_captions`
- **Start:** DET-1, INTEL-3.
- **Do:** Call INTEL-3 for transcript (cache on video); render styled ASS subtitle file from 4 styles; ffmpeg burn-in. Styles: `bold_yellow`, `subtle_white`, `karaoke`, `tiktok`.
- **End:** Each of 4 styles visually matches a reference screenshot on the same test clip.

### DET-7 · `add_text_overlay`
- **Start:** DET-1.
- **Do:** ffmpeg `drawtext` with timing + animation presets (fade/slide_up/pop). Expose style presets hook/cta/lower_third/minimal.
- **End:** Overlay lands at the exact time range on a test clip; animation visible.

### DET-8 · `add_music` + `add_sfx`
- **Start:** DET-1.
- **Do:** Ship a small royalty-free library in Supabase Storage under `audio/` (one track per vibe + SFX set). Sidechain compressor for ducking (`sidechaincompress`).
- **End:** Voice + music mix shows ducking in audio waveform; SFX lands at `at_s`.

### DET-9 · `color_grade` (LUT)
- **Start:** DET-1.
- **Do:** Bundle 6 `.cube` LUTs. ffmpeg `lut3d`.
- **End:** Each preset applies and renders under 5 s on a 10 s clip.

### DET-10 · `change_aspect_ratio` (crop + tracking)
- **Start:** DET-1.
- **Do:** Fast crop path via ffmpeg `crop`. Tracking reframe path via a Replicate tracking-reframe community model (cite chosen model in the PR).
- **End:** Both modes produce correct aspect clips; tracking mode keeps the named subject centered through a pan.

### DET-11 · `export_video`
- **Start:** DET-1.
- **Do:** Re-encode to H.264 / MP4 (or WebM/VP9) at requested bitrate and max width; write to `exports` bucket; return signed URL.
- **End:** Download button delivers a playable MP4 at requested dimensions.

---

## Track INTEL — Intelligence tools

### INTEL-1 · `describe_video`
- **Start:** INF-3, DB-4.
- **Do:** Sample N keyframes (default 4 for brief, 8 for full) via ffmpeg. Send to GPT-4o vision with prompt PRD §E.3.2. Return `{summary, objects, shots}`. Cache on `videos.shot_metadata_json` + a separate column or JSON field for objects.
- **End:** Running on 10 diverse clips returns sensible descriptions matching human labels on ≥7/10.

### INTEL-2 · `scene_detect`
- **Start:** INF-4.
- **Do:** Trigger.dev Python container with PySceneDetect. API: POST `{video_url}` → `{shots: [{index, start_s, end_s, thumbnail_url}]}`. Thumbnails into `thumbs` bucket.
- **End:** A 30 s multi-shot reel returns the correct number of shots ±1; single-shot clip returns 1.

### INTEL-3 · `transcribe` (Whisper)
- **Start:** INF-3.
- **Do:** OpenAI Whisper API. Return word-level timestamps. Handle `no_audio_track` error.
- **End:** A 30 s English clip returns accurate transcript with word timestamps within ±0.2 s of manual truth.

### INTEL-4 · `verify_edit`
- **Start:** INTEL-1, ORC-5.
- **Do:** Implement per PRD §E.3.3. Input: parent + edited video_id + instruction + optional mask. Sample matched keyframes, pass to GPT-4o vision with strict-JSON prompt. Return `{verdict, score, notes}`. Threshold `<4` = fail.
- **End:** On a crafted set of 10 clear pass / 10 clear fail cases, classification accuracy ≥ 17/20.

---

## Track MASK — Masking pipeline

### MASK-1 · Florence-2 grounding on Replicate
- **Start:** INF-3.
- **Do:** Pick a Replicate Florence-2 model version (document in README). Wrapper `groundText(videoUrl, text, anchorFrameT) → bbox`.
- **End:** On 5 test frames with obvious objects ("red jacket", "coffee cup"), bbox IOU ≥ 0.7 vs manual annotation on 4/5.

### MASK-2 · SAM2 propagation on Replicate
- **Start:** MASK-1.
- **Do:** Wrapper `propagateMask(videoUrl, initBbox, initFrameT) → mask asset URL (per-frame PNGs or video)`.
- **End:** Produce a watchable mask overlay for a 10 s clip where target stays on-screen; visible tracking throughout.

### MASK-3 · RobustVideoMatting edge refinement
- **Start:** MASK-2.
- **Do:** Feed SAM2 mask + source clip to RVM on Replicate for hair/edge cleanup; output replaces mask.
- **End:** On a hair-heavy test clip, edge Jaccard improves ≥5% vs raw SAM2 (manual eval acceptable).

### MASK-4 · `mask_object` tool end-to-end
- **Start:** MASK-3, DB-4.
- **Do:** Ties Florence-2 → SAM2 → RVM. Computes `quality_score` (confidence from Florence-2 × SAM2 IOU between frames as proxy). Writes `masks` row. Surfaces `object_not_found` / `low_confidence_mask` errors.
- **End:** On the 10-clip Week 2 gate set, ≥7/10 clips return `quality_score ≥ 0.8` with visually clean masks. **This is PRD Week-2 gate.**

### MASK-5 · Point-prompt mask regeneration
- **Start:** MASK-4.
- **Do:** Endpoint `POST /api/mask/correct` with `{video_id, x_pct, y_pct, frame_t}`. Re-runs SAM2 with point prompt instead of text.
- **End:** On a test clip with a bad text-derived mask, one click switches to a correct mask within 10 s.

### MASK-6 · Mask caching by `(video_id, object_description)`
- **Start:** MASK-4, DB-4.
- **Do:** Hash + lookup in `masks` table before running pipeline. Invalidate on source video change.
- **End:** Re-running same edit twice: first runs full pipeline, second returns in <200 ms from cache.

---

## Track SG — Scene Graph (Stage 3.5)

### SG-1 · Depth-Anything v2 wrapper
- **Start:** INF-3.
- **Do:** Replicate call for per-frame depth. Output video-format depth asset URL.
- **End:** Depth map visually tracks scene geometry on 3 test clips.

### SG-2 · Scene reasoning (GPT-4o structured JSON)
- **Start:** INTEL-1.
- **Do:** Prompt GPT-4o vision for `{camera, lighting, recommended_placement}` on N sampled frames, enforced via JSON schema. PRD §5 Stage 3.5 output shape.
- **End:** Output validates against JSON schema on 10/10 test clips; lighting direction agrees with human labels on ≥7/10.

### SG-3 · Ground plane + horizon derivation
- **Start:** SG-1.
- **Do:** Classical: PCA on depth map gradient to find horizon y, normal vector. Pure CPU, no ML.
- **End:** Unit tests on 3 synthetic depth maps give correct horizon y within ±5%.

### SG-4 · `extract_scene_graph` tool
- **Start:** SG-1, SG-2, SG-3, DB-3.
- **Do:** Orchestrate SG-1/2/3, persist to `scene_graphs` table, return compound JSON per PRD §5.
- **End:** Tool returns within 15 s on test clip; DB row populated; downstream KARD can read it.

### SG-5 · KARD integration hooks
- **Start:** SG-4, KARD-5.
- **Do:** KARD calls `extract_scene_graph` only for `mode ∈ {insert, replace_background}`. Passes depth URL as Flux Kontext ControlNet + VACE conditioning.
- **End:** On 5 insert clips, scene_graph stage appears in stream; depth map is visible in pipeline debug logs.

---

## Track GEN — Generation (text-to-video)

### GEN-1 · `generate_video` tool (Wan 2.2)
- **Start:** INF-3, DB-4, ORC-4.
- **Do:** Replicate Wan 2.2 wrapper. Streams `queued → generating (%) → downloading → completed`. Persists new `videos` row with `source_type='generated'`.
- **End:** End-to-end: FE prompt → 10 s 9:16 MP4 in player within 3 min. **PRD Week-1 gate.**

### GEN-2 · Kling 2.1 tier
- **Start:** GEN-1.
- **Do:** Add Kling option switched on `model='kling-2.1'`.
- **End:** Generating with each tier produces distinct outputs; token-level switch in UI works.

### GEN-3 · Veo 3 tier (premium)
- **Start:** GEN-1.
- **Do:** Veo 3 via Replicate. Usage behind a cost guard (per-video cap).
- **End:** A single Veo 3 generation succeeds and is logged with COGS metadata.

### GEN-4 · Reference-image conditioning
- **Start:** GEN-1.
- **Do:** Pass `reference_image_url` to Wan 2.2 where supported (i2v mode).
- **End:** Reference image visibly conditions output on 3 test cases.

---

## Track LORA — Subject LoRA training

### LORA-1 · Trainer wrapper
- **Start:** INF-3, DB-3.
- **Do:** Replicate LoRA trainer (`ostris/flux-dev-lora-trainer` or equivalent Wan-compatible). Takes source clip, extracts subject keyframes, submits training job.
- **End:** Training completes; returns a Replicate model version URL; stored in `loras` table.

### LORA-2 · Latency validation (PRD Appendix B Q1)
- **Start:** LORA-1.
- **Do:** Measure end-to-end training time on 5 clips. Publish to `docs/eval/lora-latency.md`.
- **End:** Median time ≤ 60 s on Replicate OR decision to defer this stage with linked rationale.

### LORA-3 · Parallel invocation in KARD
- **Start:** LORA-1, KARD-2.
- **Do:** Kick LoRA training in parallel with mask + keyframe-edit stages; join before VACE propagation.
- **End:** Stage timing log shows overlap; end-to-end latency does not increase vs sequential by more than max(mask, LoRA).

### LORA-4 · Cache reuse
- **Start:** LORA-1, DB-3.
- **Do:** Key on `(video_id, subject_description)`. Reuse across subsequent edits of same subject.
- **End:** Second edit on same subject skips training; latency drops by ~30–60 s.

---

## Track KARD — Core generative edit pipeline

### KARD-1 · Intent structurer (PRD §E.3.1)
- **Start:** ORC-5.
- **Do:** Sub-agent call producing the structured edit spec JSON.
- **End:** 10 sample instructions map to correct `edit_class` on 9/10.

### KARD-2 · Shot selection
- **Start:** INTEL-2, KARD-1.
- **Do:** For multi-shot videos: call `describe_video` per shot, choose shots containing the target object; downstream runs only on those shots.
- **End:** On a 3-shot test clip with target in shot 2 only, pipeline touches shot 2 only.

### KARD-3 · Anchor frame selection
- **Start:** MASK-4.
- **Do:** Pick frame 0 or best-lit frame. "Best-lit" = max luminance + min motion blur via ffmpeg stats.
- **End:** Unit test picks the correct frame on 5 clips; default frame-0 fallback when metric noisy.

### KARD-4 · Flux Kontext keyframe edit
- **Start:** KARD-3, MASK-4.
- **Do:** Replicate Flux Kontext call with `anchor_image + mask + instruction (+ optional depth for insert)`. Retry anchor once if GPT verifier scores <4.
- **End:** On 10 recolor test anchors, GPT verifier scores ≥4 on ≥8/10.

### KARD-5 · Wan 2.2 VACE propagation
- **Start:** KARD-4, MASK-4.
- **Do:** Replicate `ali-vilab/vace` call with `source_video + per_frame_mask + edited_anchor_frame + instruction`. Implement mask-guided CFG rescaling (higher inside mask). Plumb FreeInit correlated noise param if exposed.
- **End:** On 5 recolor clips, VACE output respects mask (unmasked pixels stable) and applies the edit.

### KARD-6 · Composite stage
- **Start:** KARD-5.
- **Do:** Final composite: original pixels outside mask, generated pixels inside mask, feathered edge blend (ffmpeg alphamerge + gaussian blur on mask). Guarantees background preservation.
- **End:** SSIM on unmasked region between source and final ≥ 0.99 on 5 test clips.

### KARD-7 · `edit_region` tool assembled
- **Start:** KARD-1..6, VER-1, ORC-4.
- **Do:** Full tool: intent → shot-select → mask → (LoRA parallel) → anchor edit → propagate → verify → (retry if fail) → composite. Emits stages per PRD §E.2. Modes: recolor, swap, remove, insert, replace_background.
- **End:** **PRD Week-3 gate:** on 50-clip recolor eval set, first-attempt ≥78%, post-retry ≥92%.

### KARD-8 · Targeted resampling (stage 9)
- **Start:** KARD-7, VER-2.
- **Do:** If DINOv2 drift flags specific frame ranges, re-sample only those frames via VACE with neighboring good frames as temporal conditioning. Composite back.
- **End:** On 5 partial-failure clips, targeted resample lifts verify_score by ≥0.5 vs re-roll on average.

### KARD-9 · `remove_object` mode
- **Start:** KARD-7.
- **Do:** Same pipeline with empty-scene instruction; VACE inpaint behavior.
- **End:** PRD target: 70–80% first-attempt on 50-clip set.

### KARD-10 · `insert_object` mode (with Scene Graph)
- **Start:** KARD-7, SG-5.
- **Do:** SG depth + lighting + placement fed to Flux Kontext and VACE. Use inverse mask in target region; optional reference image.
- **End:** PRD target: 70–78% first-attempt on 50-clip set.

### KARD-11 · `replace_background` mode
- **Start:** KARD-7, SG-5.
- **Do:** Inverse mask (subject preserved). Scene Graph conditioning for perspective/lighting match.
- **End:** PRD target: 78–85% first-attempt on 50-clip set.

### KARD-12 · Feature flags per stage
- **Start:** KARD-7.
- **Do:** Env-based flags: `ENABLE_LORA`, `ENABLE_FREEINIT`, `ENABLE_MASKED_CFG`, `ENABLE_TARGETED_RESAMPLE`. Default on; can toggle for ablation.
- **End:** Each flag's on/off affects pipeline path and is logged per job.

---

## Track RST — Restyle (Aleph)

### RST-1 · `restyle` tool
- **Start:** ORC-4, VER-1.
- **Do:** Runway Aleph via Replicate. Streams `submitting → generating → verifying`. Respects `strength` param.
- **End:** Cinematic / anime / claymation variants visibly differ on one clip; verify runs.

### RST-2 · Restyle on eval set
- **Start:** RST-1, EVAL-2.
- **Do:** Run on 50-clip restyle eval set.
- **End:** PRD target: 65% first-attempt, 82% post-retry.

---

## Track VER — Verification & auto-retry

### VER-1 · GPT vision judge (wires to INTEL-4)
- **Start:** INTEL-4.
- **Do:** Hook `verify_edit` into `edit_region` and `restyle` completion. Persist verdict on `jobs.verify_score`. Single auto-retry on `verdict=='fail'`. Retry count capped at 1.
- **End:** Forced-fail test run triggers exactly one retry; forced-pass does not.

### VER-2 · DINOv2 drift detector
- **Start:** INF-3.
- **Do:** Replicate DINOv2 embeddings per-frame inside mask. Server-side cosine distance between consecutive frames. Surfaces per-frame drift array on job record.
- **End:** On 5 "flickery" clips, drift peaks correlate with visually bad frames (human inspection).

### VER-3 · DINOv2 threshold calibration (PRD Appendix B Q4)
- **Start:** VER-2.
- **Do:** On 100-clip labeled set, sweep thresholds, pick best F1 for "frame is bad".
- **End:** Threshold checked in; `docs/eval/dinov2-threshold.md` records choice + ROC curve.

### VER-4 · Fusion verdict (DINOv2 + GPT judge)
- **Start:** VER-1, VER-3.
- **Do:** Weighted fusion — fail if GPT score <4 OR any frame DINOv2 drift > threshold for ≥3 consecutive frames.
- **End:** Fusion verdict stored; compared to GPT-only on a held-out set; fusion beats GPT-only by ≥5% F1 OR decision to drop DINOv2 with linked rationale.

---

## Track EVAL — Reliability eval harness

### EVAL-1 · Frozen eval video set
- **Start:** DB-1.
- **Do:** Curate 50–100 short clips per edit class (recolor, swap, remove, insert, bg_replace, restyle). Store under `evals/` bucket. Tag per class. One JSON manifest.
- **End:** Manifest checked in at `evals/manifest.json`; each clip has a human-written reference instruction and success criterion.

### EVAL-2 · Runner
- **Start:** EVAL-1, KARD-7, GEN-1.
- **Do:** CLI `pnpm eval --tool edit_region --class recolor`. Runs every clip through target tool, collects `verify_score`, `retried`, latency, COGS.
- **End:** Running on 10-clip subset produces a CSV and populates `eval_runs` table.

### EVAL-3 · Reliability dashboard data
- **Start:** EVAL-2.
- **Do:** Rollup queries: first-attempt % (verify_score ≥4 and !retried), post-retry %, mean latency, mean COGS per tool per class.
- **End:** Numbers consumed by FE-10 page match raw CSV within rounding.

### EVAL-4 · COGS instrumentation
- **Start:** ORC-3.
- **Do:** Every Replicate / OpenAI call logs price estimate per-job. Aggregated at dashboard.
- **End:** A typical session's COGS reconciles within 10% of Replicate billing for that day.

### EVAL-5 · Week-3 recolor gate run
- **Start:** KARD-7, EVAL-2.
- **Do:** Full 50-clip recolor eval. Publish result.
- **End:** Go/no-go decision document in `docs/gates/week3-recolor.md`. Green = proceed; red = triage, no Week 4.

### EVAL-6 · Week-4 all-modes gate run
- **Start:** KARD-9, KARD-10, KARD-11, RST-2.
- **Do:** Full eval across every generative tool.
- **End:** `docs/gates/week4-all-modes.md`. If PRD §5 numbers hold, prototype succeeds.

---

## Cross-cutting task: Appendix B spike tickets (parallel, day-1 start)

These answer PRD Appendix B's five open questions. Each is a 1-day focused eval, can run in parallel with scaffolding work, and gates Week 3+.

| ID | Question | Owner | Done when |
|----|----------|-------|-----------|
| SPIKE-1 | LoRA trainer latency on Replicate? | LORA | Median + p90 latency from 5 runs published. |
| SPIKE-2 | RF-Edit inversion works on VACE via Replicate? | KARD | Reproduction notebook; works OR documented fallback to DDIM. |
| SPIKE-3 | SAM2 mask quality distribution on real footage? | MASK | Histogram over 30 internal clips published. |
| SPIKE-4 | DINOv2 patch-drift threshold for "bad frame"? | VER | Threshold in checked-in config; ROC attached. |
| SPIKE-5 | Does Flux Kontext anchor propagate cleanly through VACE? | KARD | 10-clip recolor A/B (keyframe-first vs direct VACE); delta published. |

Results feed go/no-go on Week 3. If any spike fails, scope Week 3 scope accordingly.

---

## Suggested weekly assembly (matches PRD §11 gates)

**Week 1 gate — generate + trim + caption via chat end-to-end:**
- SETUP-1..3, INF-1..7, DB-1..4, FE-1..6, ORC-1..6, DET-1..7, INTEL-1..3, GEN-1, EVAL-1, SPIKE-1..5.

**Week 2 gate — clean mask on 10 test clips:**
- MASK-1..6, FE-7, DB-3, LORA-1..2, INTEL-4, SG-1..4 (partial OK — insert comes Week 4).

**Week 3 gate — 50-clip recolor eval at ≥78% / ≥92%:**
- KARD-1..7, KARD-12, VER-1..3, LORA-3..4, EVAL-2..5.

**Week 4 gate — expansion modes hold PRD §5 numbers (only if Week 3 is green):**
- KARD-8..11, SG-5, RST-1..2, VER-4, EVAL-6, FE-8..10.

---

## Conventions

- Every task PR links its task ID in the title.
- Every handler writes to `jobs.stage_logs_json` — no silent stages.
- Every new tool must have at least one end-to-end integration test against a real Replicate / OpenAI call, gated by `RUN_LIVE=1`.
- Any change to a shared contract after `SETUP-3` must be called out explicitly in the agent handoff.
- Do not self-host any model during the 4-week prototype.
