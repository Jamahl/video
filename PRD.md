# PRD: VideoCursor (Prototype)

**Scope: this document describes a technical prototype, not a SaaS launch.** The goal is to prove the pipeline — that the integration of a dozen published AI/ML techniques around an LLM orchestrator materially beats the industry ~40-55% first-attempt reliability on object-level video edits. If the pipeline holds on a frozen internal eval, the SaaS wrap (auth, billing, pricing, quotas) comes after. Until then: single-user, no auth, no billing, no tenancy, all models served via third-party APIs. The hypothesis under test is the edit pipeline, not the commercial product.

The pipeline integrates eight published techniques (SAM2, Florence-2, Wan VACE, Flux/Qwen Image Edit, RF-Edit inversion, FreeInit, DINOv2 drift detection, VideoScore) into a single orchestrated system — **Keyframe-Anchored Regional Diffusion (KARD — working name, integration is novel, not the concept)**. Each component is published. The novel contribution is the end-to-end stack, the LLM-orchestrated routing between paths, and a verification-and-targeted-resample loop that makes the system self-correcting.

---

## 1. Product (prototype)

A minimal web app. One user (us, internal testers). A chat surface beside a video player. Drop a clip or generate one, then edit via chat. No auth, no accounts, no payments. Local-dev-grade session: open the URL, get a blank project, work with it.

The core abstraction is "Cursor for video": a chat surface beside a player, tool-using agent underneath. Each new capability = a new tool. The UI does not grow as capabilities grow. This abstraction is what we're validating; the commercial shell is deferred.

**The thesis:** Runway, Pika, Luma, Kling all ship monolithic video-to-video models and expose them as text prompts. That UX lands at ~40-55% first-attempt success — well documented in r/runwayml, r/KlingAI, r/pika, and YouTube reviews (Matt Wolfe, Theoretically Media, Curious Refuge). Users call it a "slot machine." The moat is not a better base model. The moat is a better **pipeline around the model**: decompose intent, mask surgically, anchor on keyframes, verify programmatically, retry targetedly. The prototype exists to prove that claim.

## 2. Who uses the prototype

Just us. The team, internal testers, and a small hand-picked alpha group of creators after the pipeline is working. No public signup. No payment flow. The user model is "whoever has the URL." When the commercial product spins up post-prototype, the target user is amateur-to-semi-pro creators producing TikTok / Reels / Shorts — but that is a separate document.

## 3. Core User Flows

### Flow A — Generate from prompt
1. New project → "Generate"
2. Enter prompt, aspect ratio, duration, model tier (fast / balanced / premium)
3. Streaming status (1-3 min)
4. Video appears, ready to chat-edit
5. Iterate in chat — each edit creates a new version; sidebar shows lineage
6. Export

### Flow B — Upload existing footage
1. New project → drop clip
2. System auto-transcribes, scene-detects, describes contents
3. Chat seeds with suggestions ("caption it? reframe 9:16? trim the silent intro?")
4. Same iteration loop
5. Export

### Flow C — Iterate a generative edit (the hard path, made bearable)
1. User: "Make her jacket green"
2. KARD pipeline runs (see §5). User sees stage-by-stage progress: `Masking jacket → Editing keyframe → Propagating → Verifying`
3. Output appears in the player as a new version next to the original
4. If verify fails or user dislikes, refine in chat ("more saturated", "darker green, matte not glossy"). System re-runs with adjusted params — **never** re-rolls the whole video
5. Full lineage preserved; any version revertable

## 4. Feature Scope

Tools grouped by reliability class. Users never see this mapping.

### Deterministic tools (≥99%, effectively instant)

| Tool | Implementation |
|------|---------------|
| `trim`, `change_speed`, `concat`, `split` | ffmpeg |
| `change_aspect_ratio` | ffmpeg crop + tracking-aware reframe (Replicate) |
| `add_captions` (Bold Yellow / Subtle / Karaoke / TikTok preset) | Whisper + ffmpeg ASS burn-in |
| `add_text_overlay` (hooks, CTAs, lower-thirds) | ffmpeg drawtext + animation presets |
| `add_music` (vibe picker, auto-duck under voice) | Royalty-free library + ffmpeg sidechain |
| `add_sfx` | Library + ffmpeg mix |
| `color_grade` (LUT presets) | ffmpeg LUT |

### Generative tools (target 75-85% first-attempt via KARD — see §5)

| Tool | Pipeline |
|------|----------|
| `generate_video` | Wan 2.2 (cheap) / Kling 2.1 (balanced) / Veo 3 (premium), Replicate |
| `edit_region` | KARD pipeline — handles recolor, swap, material change, appearance alter as one primitive |
| `remove_object` | KARD with empty-scene prompt |
| `insert_object` | KARD with reference-image conditioning |
| `replace_background` | KARD with inverse mask |
| `extend_video` | Wan VACE temporal inpaint |
| `restyle` (cinematic, anime, claymation) | Runway Aleph (global v2v — the one case we accept full-frame regeneration) |
| `lipsync_replace` | Third-party lipsync (fast-follow, not v1) |

### Intelligence services (invoked by KARD or the OpenAI GPT orchestrator directly)

| Service | Implementation |
|---------|---------------|
| `mask_object` | Florence-2 → SAM2 → SAM2Long → Cutie fallback → RobustVideoMatting edge refinement |
| `scene_detect` | PySceneDetect — decomposes uploads into shots |
| `describe_video` | OpenAI GPT-4o / GPT-5 vision on keyframes |
| `verify_edit` | DINOv2 patch-drift detector + VideoScore VLM judge + optical-flow consistency |
| `transcribe` | OpenAI Whisper |

## 5. Reliability Strategy — Keyframe-Anchored Regional Diffusion (KARD)

This is the invention. Every generative edit runs through KARD. Each stage below is drawn from published research; the novel contribution is the integration, the OpenAI GPT-driven routing, and the verification loop closing the system.

```
Intent parse  →  Shot select  →  Mask  →  Keyframe edit  →  Propagate  →
    ↓                                                            ↓
Subject LoRA (parallel)                                        Verify
                                                                ↓
                                                        Targeted resample
                                                                ↓
                                                       Temporal smooth
                                                                ↓
                                                          Composite
```

### Stage 1 — Intent parsing (OpenAI GPT orchestrator)
Turn natural language ("make her jacket green") into a structured edit spec: object description, change description, preservation targets, reference image if provided. Classify edit type → chooses pipeline path.

### Stage 2 — Shot selection (PySceneDetect + VLM)
For multi-shot footage, identify which shots contain the target object and run only on those. Typical win: 3-5× fewer frames touched, 3-5× lower cost, meaningfully higher reliability (Wan 2.2 VACE has fewer places to hallucinate).

### Stage 3 — Text-to-mask (Florence-2 → SAM2 → SAM2Long → Cutie → matting)
The production-grade segmentation stack:
- **Florence-2 grounding** on anchor frame → bounding box from description
- **SAM2** propagates mask across frames with streaming memory
- **SAM2Long** training-free memory-tree modification for long-clip robustness ([arXiv:2410.18983](https://arxiv.org/abs/2410.18983))
- **Cutie** fallback on detected occlusion ([CVPR 2024](https://arxiv.org/abs/2310.12982))
- **RobustVideoMatting** or **ViTMatte** for hair/edge refinement
- Temporal Gaussian smoothing on mask boundaries + 2-3px dilation

Expected mask quality on clean single-object short-form: ~88-92%. Degrades on crowds, fast camera, motion blur. Fallback: user clicks the object in the player → mask regenerated from click prompt.

### Stage 3.5 — Scene Graph Extraction (runs in parallel with Stage 3, required for insert / replace_background / physics-sensitive edits)

Before touching diffusion, extract a structured scene understanding. Fed to Flux Kontext and Wan VACE as ControlNet-style conditioning to enforce physical consistency. This is the novel differentiator — Adobe Firefly, Runway, Pika, Luma all skip structured scene grounding and rely on the diffusion model's implicit priors. The result is inserts that float like stickers and backgrounds that bleed onto the subject.

Extracted signals:

| Signal | Model | Latency | Purpose |
|--------|-------|---------|---------|
| Per-frame depth map | Depth-Anything v2 or Marigold (Replicate) | 2-4s | Depth conditioning for VACE; enables correct occlusion order |
| Scene reasoning | GPT-4o / GPT-5 vision with structured JSON output | 3-5s | Camera motion/angle, lighting direction + color temp, recommended placement coordinates + scale |
| Camera parameters | MASt3R / DUSt3R (Replicate, optional) | 5-10s | FOV, intrinsics — enables perspective-correct inserts. Skip for prototype |
| Ground plane + horizon | Derived from depth map + PCA | <1s classical | Foot-contact for inserted objects |
| Lighting direction + shadow geometry | GPT-4o vision + classical derivation | 2-3s | Synthesized shadow at composite time — kills the "sticker" look |

Output:

```json
{
  "camera": {"motion": "static|pan|dolly", "angle": "eye|low|high"},
  "depth_map_url": "...",
  "ground_plane": {"y_horizon_px": 420, "normal": [0, 1, 0]},
  "lighting": {
    "key_direction": "upper-right",
    "color_temp_k": 4800,
    "hardness": "soft",
    "shadow_offset_px": [40, 10]
  },
  "recommended_placement": {
    "x_pct": 30, "y_pct": 65,
    "depth_order": "mid-foreground",
    "scale_relative_to_frame": 0.4
  }
}
```

How it flows into later stages:
- Stage 4 (keyframe edit): Flux Kontext receives depth map as ControlNet-Depth conditioning + placement hint in prompt
- Stage 5 (VACE propagation): depth map fed as per-frame control signal; Wan VACE respects occlusion across frames
- Post-composite: synthesized shadow layer added classically from lighting direction + placement (fast, cheap, big realism win)

**Expected reliability lift on insert-class edits:** 55-65% → 70-78% first-try (estimate; validate on Week 3 eval set). Biggest gains in occlusion correctness + lighting match. Scene-graph stage is **not required** for recolor or simple object swap — those stages skip it for speed. Trigger rule: GPT orchestrator requests scene graph only when edit class is `insert`, `replace_background`, or user explicitly wants physics correctness.

Prototype scope: ship depth-map + scene-reasoning extraction. Defer MASt3R camera params and synthesized shadow pass to commercial wrap — add back if eval shows insert failures concentrated around perspective errors or flat shadows.

### Stage 4 — Keyframe-first editing (the core novel bet)
Based on **AnyV2V** ([TMLR 2024, arXiv:2403.14468](https://arxiv.org/abs/2403.14468)) and **I2VEdit** ([SIGGRAPH 2024](https://arxiv.org/abs/2405.16537)): instead of feeding the whole video to a v2v model, edit a single anchor frame with a mature image editor, then propagate through the video.

Image editing in 2025 is 85-92% reliable (Flux Kontext / Qwen Image Edit / Nano Banana). Video editing is not. By delegating the *semantic* change to the image domain (Flux Kontext) and using Wan 2.2 VACE only for *propagation*, we import image-editing reliability into video.

Implementation:
- Select anchor frame (typically frame 0, or best-lit frame for subject visibility)
- Run **Flux Kontext** (or **Qwen Image Edit** as alternative, or **SDXL inpaint** for structural edits) on the anchor with the mask and instruction
- Verify anchor edit with GPT vision — if bad, retry anchor before touching video
- Good anchor frame = foundation for reliable propagation

### Stage 5 — Regional propagation (Wan VACE + inversion + guidance tricks)
Wan 2.2 VACE ([arXiv:2503.07598](https://arxiv.org/abs/2503.07598)) accepts: the original video, the edited anchor frame (first-frame conditioning), the per-frame mask, and the instruction.

Critical reliability tricks stacked on top:
- **RF-Edit inversion** ([arXiv:2410.10792](https://arxiv.org/abs/2410.10792)) — closed-form rectified-flow inversion. Preserves source structure far better than DDIM on flow-matching models like Wan
- **Mask-guided CFG rescaling** — higher classifier-free guidance inside mask, lower outside. Reduces prompt leakage into unmasked regions (the universal bleed failure mode)
- **FreeInit correlated noise** ([ICCV 2024](https://arxiv.org/abs/2312.07537)) — reduces flicker at zero training cost
- **Spatio-temporal attention masking** — Ctrl-Adapter-family trick, constrains attention to the masked region's temporal volume

### Stage 6 — Per-clip subject LoRA (parallel with stages 3-4, the secret weapon)
Train a tiny LoRA (30-60s, ~$0.05 compute) on the source clip's subject before running stage 5. Locks identity preservation. Based on **test-time training for video** (TTT-video, 2025 preprints; DreamBooth-per-clip pattern). This is the single biggest unshipped reliability lever — every published mask-based SaaS skips it for cost reasons. We absorb the cost; it's worth it.

### Stage 7 — Best-of-2 parallel generation
Run two seeds in parallel on stage 5. Common failure is one bad seed, not wrong approach. ~1.8× cost, measurable reliability gain. GPT vision picks the winner.

### Stage 8 — Automated verification
Three complementary signals, weighted fusion:
- **DINOv2 patch-cosine drift** between consecutive frames inside the masked region — cheap, learning-free artifact detector, flags per-frame problems
- **VideoScore** ([arXiv:2406.15252](https://arxiv.org/abs/2406.15252)) — VLM trained on 37K human-rated videos across 5 axes (temporal consistency, visual quality, etc.)
- **GPT vision** keyframe judge — "was the requested edit actually applied? rate 1-5"
- **Optical-flow consistency** — RAFT flow on original vs. edit should match outside the masked region

### Stage 9 — Targeted resampling (novel)
Nobody in production does this. If verification flags specific frames or frame-ranges as bad (not the whole clip), re-sample only those frames using neighboring good frames as temporal conditioning. Avoids the industry pattern of re-rolling the entire 5-second clip when only 10 frames have flicker.

### Stage 10 — Temporal smoothing (conditional)
If post-verify still shows flicker, apply **FlowVid** ([CVPR 2024](https://arxiv.org/abs/2312.17681)) or **RAVE** ([arXiv:2312.04524](https://arxiv.org/abs/2312.04524)) style consistency pass on the masked region only. Usually not needed after the guidance tricks in stage 5.

### Stage 11 — Composite
Final output: unmasked pixels from original (pixel-exact), masked pixels from generation, feathered edge blend. The background-preservation guarantee is *architectural*, not a model promise.

### Reliability targets (research-calibrated, not aspirational)

These numbers are grounded in community reports on VACE + SAM2 + guidance-trick stacks, adjusted up for the additive gains of keyframe anchoring, subject LoRA, best-of-2, and targeted resample. Where research is thin, we flag as hypothesis:

| Capability | First-attempt | After 1 auto-retry | Industry baseline |
|------------|---------------|-------------------|-------------------|
| `add_captions`, `trim`, `change_speed`, `add_music`, `color_grade` | 99% | — | 99% |
| `generate_video` (subjective acceptability) | 85% | 95% | 70-80% |
| `edit_region` — recolor | **78-85%** | **92%** | 50-60% |
| `edit_region` — material/texture swap | **70-78%** | **88%** | 40-50% |
| `edit_region` — full object swap | **60-70%** | **82%** | 30-40% |
| `remove_object` | **70-80%** | **88%** | 40-55% |
| `insert_object` (with Scene Graph Conditioning) | **70-78%** | **85%** | 30-40% |
| `replace_background` (with Scene Graph Conditioning) | **78-85%** | **92%** | 45-55% |
| `restyle` (global, Aleph path) | 65% | 82% | 50-60% |

Insert and replace_background targets revised upward from earlier drafts due to the addition of Stage 3.5 Scene Graph Conditioning — depth + lighting + placement coordinates fed explicitly into diffusion, removing the "floating sticker" and "bleeding background" failure modes that plague naive v2v inserts.

Industry baselines from aggregated Reddit / YouTube review data 2024-2025.

Translation for non-technical readers: we aim to move object-level edits from "slot machine" (~50% first try) to "tool" (~80% first try, ~90% after one retry). A creator sitting down for a 30-minute edit session does 5-10 generative edits. Under industry baselines, that is 2-5 failures; under KARD targets, it is 0-2 failures. This is the difference between "AI video editor" and "AI video experiment."

### What is novel vs. what is existing

Every component in KARD is published. We invented none of them.

**Novel in integration and production:**
1. First SaaS combining all techniques in a single pipeline
2. LLM-orchestrated routing between KARD paths (full regional vs. global restyle vs. deterministic)
3. **Scene Graph Conditioning (Stage 3.5)** — structured depth + lighting + placement extraction fed to diffusion as explicit physics priors. Adobe Firefly, Runway, Pika, Luma all skip this. Directly addresses the dominant insert-class failure mode
4. Targeted per-frame resampling driven by DINOv2 drift + VideoScore (stage 9) — we do not know of a production system doing this
5. Per-clip subject LoRA absorbed into the user-facing latency budget — published in research, never shipped to consumers
6. Verification runs internally and gates auto-retry — user sees successful output, not the score

**Honest risks:** some research techniques have not been validated at production scale. Subject-LoRA latency might push edits past the 3-min ceiling. SAM2 mask quality is the upstream bottleneck — if masking fails, the rest of the pipeline fails. We mitigate by exposing the mask in the UI so the operator can correct it in one click.

**Prototype simplifications (v1 of the prototype, expand later if pipeline holds):**
- Drop SAM2Long + Cutie fallback — use SAM2 alone; revisit if mask quality blocks progress
- Drop VideoScore + RAFT as verifiers — use GPT vision judge as sole signal during prototype
- Keep DINOv2 drift detector (runs on Replicate), drop FlowVid/RAVE smoothing unless flicker blocks a demo
- Drop best-of-2 as default — run best-of-1 with 1 retry budget during prototype; re-enable best-of-N once cost analysis is done on production

## 6. Architecture (prototype)

Everything served via third-party APIs. No self-hosted GPUs. Runtime surfaces are limited to Vercel for the web app, Supabase for storage/state, Trigger.dev for long-running workers, OpenAI for orchestration/transcription, and Replicate for visual/generative models.

```
[Browser: Next.js 15 + chat UI + video player + version tree]
            ↓ (Vercel AI SDK: streaming + tool-use UI)
[Next.js API routes: orchestrator]
            ↓
[OpenAI GPT-4o / GPT-5 with tool use]  ← plans + chooses tools
            ↓
[Tool dispatcher]
   │
   ├─ Deterministic lane
   │      └─ ffmpeg in Trigger.dev workers for all deterministic video/audio ops
   │
   ├─ KARD generative lane (all Replicate)
   │      ├─ Florence-2 grounding (Replicate)
   │      ├─ SAM2 (Replicate)
   │      ├─ RobustVideoMatting (Replicate)
   │      ├─ Flux Kontext / Qwen Image Edit (Replicate)
   │      ├─ Wan 2.2 VACE (Replicate, ali-vilab/vace)
   │      ├─ Subject-LoRA trainer (Replicate — ostris/flux-dev-lora-trainer or Wan-compatible trainer)
   │      └─ DINOv2 embedding endpoint (Replicate) — drift detector runs post-hoc in our server code
   │
   ├─ Global generative fallback
   │      └─ Runway Aleph (Replicate) — restyle only
   │
   ├─ Intelligence lane
   │      ├─ Whisper transcription (OpenAI API)
   │      ├─ PySceneDetect (runs in a Trigger.dev Python container, CPU-only)
   │      └─ GPT vision verifier + describer (OpenAI API)
   │
   └─ Storage / state
          ├─ Supabase Storage (video assets, signed URLs)
          └─ Supabase Postgres (projects, versions, messages, jobs, masks, loras)

[Queue: Trigger.dev for long-running tool execution + polling Replicate webhooks]
[Realtime: Supabase Realtime — pushes job progress → chat stream]
[No auth, no Stripe, no fly.io GPU workers, no custom model serving]
```

**Why all-Replicate for the prototype:** the only thing we need to prove is that the pipeline works and the reliability numbers hold. Self-hosting SAM2 or DINOv2 on fly.io saves money at scale but adds a week of ops setup for zero learning about the pipeline. Defer. When commercial volume justifies it, migrate the small-model steps to fly.io / Modal / Runpod for margin. Until then, eat the Replicate markup.

**What is *not* on Replicate:** OpenAI GPT + Whisper go direct to OpenAI. PySceneDetect is a Python library, runs in a Trigger.dev Python container. ffmpeg runs in Trigger.dev workers for the full deterministic lane.

## 7. Data Model (prototype)

No users table, no billing ledger. Single-tenant. Projects live without owners.

```sql
projects(id, name, created_at, archived_at)

videos(
  id, project_id, parent_id, source_type,
  prompt, video_url, thumb_url,
  duration_s, aspect_ratio,
  shot_metadata_json,   -- scene cuts, dominant objects, transcript
  subject_lora_url,     -- cached per-subject identity LoRA (Replicate model version)
  created_at
)

masks(
  id, video_id, object_description,
  sam2_output_url,
  quality_score,
  created_at
)

messages(
  id, project_id, role, content,
  tool_calls_json, created_video_id, created_at
)

jobs(
  id, project_id, video_id, tool_name, params_json,
  status,               -- queued | masking | training_lora | keyframe | propagating | verifying | retrying | succeeded | failed
  stage_logs_json,      -- per-stage pipeline logs for debugging and showing the operator
  replicate_ids_json,
  output_url, error,
  verify_score,         -- GPT-vision judge during prototype; broader fusion once VideoScore/RAFT re-enter
  retry_count, parent_job_id,
  started_at, finished_at
)
```

When the commercial product arrives: add `users`, `ledger`, `owner_id` on `projects`, `credits_charged` on `jobs`. Everything else stays.

## 8. Tech Stack (prototype)

- **Frontend:** Next.js 15 App Router, Tailwind, shadcn/ui, Vercel AI SDK
- **LLM orchestration:** OpenAI GPT-4o / GPT-5 (tool use + vision) via OpenAI API
- **Video models:** Wan 2.2 + VACE, Kling 2.1, Veo 3, Runway Aleph — Replicate
- **Image editing:** Flux Kontext, Qwen Image Edit, SDXL Inpaint — Replicate
- **Masking:** Florence-2, SAM2, RobustVideoMatting — Replicate
- **Verification:** DINOv2 embeddings (Replicate) + GPT vision judge (OpenAI)
- **Subject LoRA training:** Replicate (ostris/flux-dev-lora-trainer or Wan-compatible)
- **Transcription:** Whisper (OpenAI)
- **Scene detection:** PySceneDetect in a Trigger.dev Python container
- **Deterministic edits:** fluent-ffmpeg in Trigger.dev workers
- **Storage + DB + Realtime:** Supabase (no Auth module)
- **Queue:** Trigger.dev
- **Hosting:** Vercel
- **Analytics + errors:** PostHog + Sentry (optional during prototype)
- **Not in prototype:** Supabase Auth, Stripe, fly.io GPU workers, self-hosted SAM2/DINOv2/VideoScore/RAFT/FlowVid

## 9. Orchestration Layer

The chat is the entire UI. Every action — generate, trim, caption, music, reframe, color grade, edit region, export — is an OpenAI GPT tool call triggered by a user message. The user never clicks a button outside the chat to run a tool.

**Four classes of tool, summarized:**

| Class | Latency | Examples | Behavior |
|-------|---------|----------|----------|
| **Intelligence** | <5s | `scene_detect`, `describe_video`, `mask_object`, `transcribe`, `verify_edit` | Pre-condition / analysis; GPT calls these before choosing a primary tool when intent is ambiguous |
| **Deterministic** | 1-15s | `trim`, `change_speed`, `concat`, `split`, `add_captions`, `add_text_overlay`, `add_music`, `add_sfx`, `color_grade`, `change_aspect_ratio`, `export_video` | Fast, reliable, optimistic UI; chain freely |
| **Generation** | 30s-3min | `generate_video` | Long-running; emit progress updates |
| **KARD editing** | 1-3min | `edit_region`, `restyle` | Long-running; stage-by-stage progress; internal verify + auto-retry |

**GPT's job on each user message:**

1. Decide: single tool, chained tools, or need clarification?
2. If long-running: state the plan in one sentence, then invoke.
3. Stream stage-level progress from the tool back into chat.
4. On completion, confirm in one sentence.
5. On tool failure: say what failed and propose a next step.

Full tool schemas, sub-agent prompts, worked conversation examples, the streaming protocol, and the error-recovery playbook are consolidated in **Appendix E — Orchestration & Prompts**.

## 10. UI Layout

```
┌───────────────────────────────────────────────────────┐
│ Project name                          [Download MP4]│
├────────────────────────────┬──────────────────────────┤
│                            │  Versions                │
│     [Video Player]         │  ● v4  "green jacket"   │
│        ▶ ─────────         │  ○ v3  "captions"       │
│                            │  ○ v2  "trim to 15s"    │
│                            │  ○ v1  "original"       │
├────────────────────────────┴──────────────────────────┤
│  Chat                                                 │
│  GPT: Generated 12s clip. Ready to edit.              │
│  You: yellow captions + recolor jacket green          │
│  GPT: Plan — captions (~10s), then recolor (~90s).   │
│       ✓ Captions added.                               │
│       Masking jacket… ✓                               │
│       Training subject lock… ✓                        │
│       Editing keyframe… ✓                             │
│       Propagating… ✓                                  │
│       Verifying… ✓ shipped as v4.                     │
│  [Type a message or drop a reference image…]     [↑] │
└───────────────────────────────────────────────────────┘
```

Three regions only. The KARD stage log, streamed into chat while a long job runs, is the UX move that turns "slot machine" into "tool" — users see what the system is doing and trust it more. Verification runs silently in the background; the user only hears from it if the job fails or gets retried.

## 11. Build Plan (prototype)

4-week prototype. Scope is the pipeline, not a product.

| Week | Focus |
|------|-------|
| **1** | Scaffold Next.js + Supabase (storage + DB, no auth) + Replicate + OpenAI. Generation pipeline (Wan 2.2 via Replicate). Chat UI with OpenAI tool use streaming. Core deterministic tools: trim, captions, speed, text overlay. Version tree + revert. **Gate: can we generate + trim + caption a clip end-to-end via chat?** |
| **2** | Masking via Replicate (Florence-2 + SAM2 + RobustVideoMatting). Mask quality display. One-click user mask correction UI. Subject LoRA trainer wired up via Replicate. **Gate: can we produce a clean per-frame mask for "the red jacket" on 10 test clips?** |
| **3** | Core KARD: intent parse → shot select → keyframe edit (Flux Kontext) → Wan VACE propagation with mask-guided CFG + FreeInit → composite. End-to-end `edit_region` working on recolor. **Gate: reliability numbers from §5 on a 50-clip eval set for recolor?** |
| **4** | Expand: `remove_object`, `replace_background`, `insert_object`, `restyle` (Aleph). DINOv2 drift detector + GPT vision verifier + single auto-retry. Internal reliability dashboard. **Gate: do §5 numbers hold across edit types? If yes, prototype succeeds and we green-light commercial wrap.** |

Each gate is a go/no-go. If week 2 masking doesn't clear on diverse footage, week 3 is pointless — triage root cause before proceeding.

**Out of the 4-week prototype:** auth, Stripe, pricing page, landing page, onboarding, watermarking, quotas, keep-warm cron, multi-vendor fallback, Sentry/PostHog polish. All deferred to the post-prototype commercial wrap.

## 12. Risks and Mitigations

| Risk | Mitigation |
|------|-----------|
| Pipeline latency inflates past 3 min | Parallelize LoRA training with mask + keyframe stages; cache masks and LoRAs per video; keep best-of-N off by default during prototype |
| SAM2 fails on hard footage → whole pipeline fails | One-click user correction UI (click object in player); fallback to user-drawn mask; log every mask quality score for analysis |
| Research techniques underperform at production scale | Feature-flag every stage; measure reliability per technique per edit type on the frozen eval set; kill anything that doesn't earn its latency/cost |
| Replicate rate limits or downtime | Exponential-backoff retry; log failures; accept the risk during prototype (multi-vendor fallback deferred to commercial wrap) |
| Replicate cold starts add 30-60s to first request | Live with it during prototype. Keep-warm cron is a commercial-wrap concern |
| RF-Edit doesn't work on VACE out of the box | Fall back to standard DDIM inversion at cost of some structure preservation; note for research follow-up |
| 4-week plan is optimistic for this integration | Prototype scope cuts ruthlessly — if week 3 recolor is at 65% instead of 78%, ship that and learn, don't chase more edit types |
| Music licensing, deepfake abuse, legal concerns | Deferred — these are commercial-wrap concerns, not prototype concerns |

## 13. Pricing

**Deferred.** No pricing, no billing, no tiers during prototype. Pricing hypothesis from earlier drafts is preserved below as the starting point for the commercial wrap but does not apply to the prototype:

- Free: $0, 50 credits, watermarked exports, Wan 2.2 only
- Creator: $19/mo, 1,000 credits/mo
- Pro: $49/mo, 3,000 credits/mo, Veo 3, best-of-2 default
- Studio: $199/mo, 15,000 credits/mo, API, 3 seats

During prototype: track unit COGS per edit so the pricing model has real data behind it when we commercialize.

## 14. Out of Scope (prototype)

Deferred to commercial wrap:

- Auth (Supabase Auth)
- Billing (Stripe), credits, quotas, watermarking
- Landing page, onboarding, marketing site
- Multi-vendor fallback for model outages
- Keep-warm infra and cold-start mitigation
- Team workspaces, org roles, seats
- API access for third parties
- Export watermarks and tier-gated features
- Content moderation / legal abuse-prevention pass
- Music licensing deals (use royalty-free pilot library only)

Out of scope entirely (not even in the commercial wrap at first ship):

- Multi-clip timeline editor (the point is we don't have one)
- Real-time collaboration
- Mobile native apps
- AI voiceover, lipsync replace
- TwelveLabs semantic search (unless "find the part where..." emerges as a real need)
- On-prem tier

## 15. Success Bar (prototype)

A successful prototype produces, on a frozen internal eval of 50-100 short clips per edit type, the following measured reliability:

- Generate a 10-15s video from prompt in under 3 min (85%+ subjective acceptability)
- **`edit_region` recolor at ≥78% first-attempt, ≥92% after one auto-retry — the headline technical claim**
- `remove_object`, `replace_background` at comparable reliability
- `insert_object` and full object swap at ≥60% / ≥80%
- Full edit round-trip (mask → keyframe → propagate → verify) under 3 min for a 10s clip
- Version tree lets user compare any two versions side-by-side on demand
- Version tree with revert working
- Entire flow in chat — no timeline panel, no layer stack
- Reliability dashboard populated and reproducible

**If these numbers hold:** commercial wrap is justified — add auth, billing, landing, quotas.
**If these numbers don't hold:** the thesis of the product is wrong. Stop, diagnose, either re-scope or kill the project.

## 16. Cost Model (prototype — per-edit COGS)

One user, running edits against Replicate and OpenAI. No revenue side.

Per-video COGS for a typical test session (1 generation + 5 deterministic edits + 2 regional generative edits, best-of-1 with 1 retry on one of them):

- Wan 2.2 generation: ~$0.20
- Whisper + scene-detect + describe: ~$0.03
- ffmpeg edits (×5): ~$0
- SAM2 + Florence-2 + matting on Replicate (×2): ~$0.20 (Replicate markup vs self-hosted ~$0.06)
- Subject LoRA training on Replicate (×2): ~$0.40 (vs ~$0.10 self-hosted)
- Flux Kontext keyframe edit (×2): ~$0.04
- Wan VACE regional propagation (×2, with amortized 1 retry): ~$1.40
- DINOv2 embedding + GPT vision verification: ~$0.10
- OpenAI orchestration: ~$0.15
- **Total prototype COGS: ~$2.50 per finished video**

Premium (Veo 3 + restyle): $7-13 per video.

The prototype is ~20% more expensive than a self-hosted production setup because we eat Replicate markup on SAM2/DINOv2/LoRA — this is the acceptable tax for zero-ops. Running 500 test videos = ~$1,250 — a reasonable prototype budget. Self-hosting becomes worth it at ~$10k/mo in model spend, i.e. post-prototype scale.

## 17. Why This Can Win

The video-gen space is crowded with labs shipping better base models. Users don't experience a 2% improvement in FID. They experience "did this actually recolor the jacket, or did it also change her face."

Every major competitor — Runway, Pika, Luma, Kling, Hailuo — ships the same architectural pattern: global v2v with a text prompt. Kling's Multi-Elements is the closest exception, and it still lacks verification, best-of-N, subject LoRA, or targeted resampling.

Our bet:
1. **GPT as orchestrator** — the intent-understanding model needs to be smarter than any single video model
2. **KARD pipeline** — mask-first + keyframe-anchored + subject-locked + verified + targeted-retried
3. **Verification gates auto-retry** — failed edits get re-run before the user sees them; the pipeline is self-correcting
4. **Chat as the only interface** — the moment we add a timeline, we become Descript

Individually, every research technique we use is public. **No competitor has shipped them composed.** The integration, the orchestration, the verification loop, and the self-correcting retry — that is the product.

If our reliability numbers hold on internal eval, creators will stop thinking of AI video editing as a gamble. That is the moat.

---

## Appendix A — Research References

- Wan 2.2 / VACE: [arXiv:2503.07598](https://arxiv.org/abs/2503.07598), [github.com/ali-vilab/VACE](https://github.com/ali-vilab/VACE)
- SAM2: Ravi et al., Meta, 2024 — [ai.meta.com/sam2](https://ai.meta.com/sam2/)
- SAM2Long: [arXiv:2410.18983](https://arxiv.org/abs/2410.18983)
- Cutie: [arXiv:2310.12982](https://arxiv.org/abs/2310.12982)
- Florence-2: [arXiv:2311.06242](https://arxiv.org/abs/2311.06242)
- AnyV2V: [arXiv:2403.14468](https://arxiv.org/abs/2403.14468)
- I2VEdit: [arXiv:2405.16537](https://arxiv.org/abs/2405.16537)
- RF-Edit / RF-Inversion: [arXiv:2410.10792](https://arxiv.org/abs/2410.10792)
- FreeInit: [arXiv:2312.07537](https://arxiv.org/abs/2312.07537)
- VideoScore: [arXiv:2406.15252](https://arxiv.org/abs/2406.15252)
- FlowVid: [arXiv:2312.17681](https://arxiv.org/abs/2312.17681)
- RAVE: [arXiv:2312.04524](https://arxiv.org/abs/2312.04524)
- Flux Kontext: Black Forest Labs, 2024 — [blackforestlabs.ai](https://blackforestlabs.ai/)
- Qwen Image Edit: Alibaba, 2024
- VideoShop: ECCV 2024
- ReVideo: NeurIPS 2024 — [arXiv:2405.13865](https://arxiv.org/abs/2405.13865)
- DINOv2: Meta AI, 2023 — [arXiv:2304.07193](https://arxiv.org/abs/2304.07193)
- RobustVideoMatting: [peterl1n.github.io/RobustVideoMatting](https://peterl1n.github.io/RobustVideoMatting/)

## Appendix B — Open Technical Questions for Week 1

1. Can subject LoRA train in under 60s on Replicate's hosted trainer? If not, prototype edit latency blows past 3 min.
2. Does RF-Edit inversion work out of the box on VACE via Replicate, or does it need a custom wrapper? If custom, defer to the commercial wrap.
3. What is the actual SAM2 mask-quality distribution on real footage (not benchmark data)? Drives whether we need matting at all.
4. DINOv2 patch-drift: what threshold correlates with human-judged "this frame is bad"? Requires an internal 100-clip eval set.
5. Keyframe-first editing on Flux Kontext: does the edited frame propagate cleanly through VACE, or does the model drift back toward the source appearance? This is the core bet — test day 1 of week 3.

These five questions gate whether the pipeline's reliability targets hold. Each answerable in a day of focused eval. Gate Week 3+ build on their resolution.

## Appendix C — AI / ML Inventory (suggestions, prototype serving)

Consolidated list of every AI/ML model in the prototype and its role. Each entry is **a suggestion** — final picks may change based on Appendix B eval work, model availability on Replicate, and prototype learnings.

**Serving principle for prototype:** all models via third-party APIs (Replicate or OpenAI). No self-hosting. Commercial wrap may migrate some models (SAM2, DINOv2, LoRA training) to self-hosted GPUs for margin.

### Reasoning & language (LLM — OpenAI API)

| # | Role | Suggested model | Where served | What it does |
|---|------|----------------|--------------|--------------|
| 1 | **Chat orchestrator** | OpenAI GPT-4o / GPT-5 | OpenAI | Reads user messages, plans, calls tools, streams progress |
| 2 | **Tool-use planner** | same | OpenAI | Picks pipeline path (KARD vs deterministic vs restyle) |
| 3 | **Intent structurer** | same | OpenAI | Parses "make her jacket green" → `{object, change, preserve, refs}` |
| 4 | **Clarifier** | same | OpenAI | Asks one disambiguating question if needed |
| 5 | **Auto-suggester** | same | OpenAI | On upload, proposes first edits |
| 6 | **Vision describer** | GPT-4o / GPT-5 vision | OpenAI | Describes clip contents from keyframes |
| 7 | **Vision verifier** | GPT-4o / GPT-5 vision | OpenAI | Judges before/after: "did the edit land? 1-5" |
| 8 | **Best-of-N judge** | GPT-4o / GPT-5 vision | OpenAI | Picks the better of two seeds (enabled post-prototype) |

### Grounding & segmentation

| # | Role | Suggested model | Where served | What it does |
|---|------|----------------|--------------|--------------|
| 9 | **Text-to-box grounding** | Florence-2 (Microsoft) | Replicate | Object description → bounding box on anchor frame |
| 10 | **Mask propagation** | SAM2 (Meta) | Replicate | Per-frame mask, tracks through video |
| 11 | **Long-clip memory** | SAM2Long | *Deferred* | Skipped in prototype; re-evaluate if SAM2 alone fails on test footage |
| 12 | **Occlusion fallback** | Cutie | *Deferred* | Skipped in prototype |
| 13 | **Mask edge refinement** | RobustVideoMatting | Replicate | Clean mask edges (hair, fine detail) |

### Scene understanding (KARD Stage 3.5)

| # | Role | Suggested model | Where served | What it does |
|---|------|----------------|--------------|--------------|
| 13a | **Depth estimation** | Depth-Anything v2 (or Marigold) | Replicate | Per-frame depth map → feeds VACE as ControlNet conditioning for occlusion correctness |
| 13b | **Scene reasoning + placement** | GPT-4o / GPT-5 vision (structured JSON output) | OpenAI | Camera motion, lighting direction/temp, recommended placement coords + scale for inserts |
| 13c | **Camera parameters** | MASt3R / DUSt3R | *Deferred to commercial wrap* | FOV + intrinsics for perspective-correct inserts. Prototype uses depth-only |

### Generative — image (keyframe editing)

| # | Role | Suggested model | Where served | What it does |
|---|------|----------------|--------------|--------------|
| 14 | **Primary keyframe editor** | Flux Kontext (Black Forest Labs) | Replicate | Edits anchor frame with mask + instruction |
| 15 | **Alt keyframe editor** | Qwen Image Edit (Alibaba) | Replicate | Fallback / certain edit types |
| 16 | **Structural inpaint** | SDXL Inpaint | Replicate | Heavy structural edits |

### Generative — video

| # | Role | Suggested model | Where served | What it does |
|---|------|----------------|--------------|--------------|
| 17 | **Text-to-video (cheap)** | Wan 2.2 | Replicate | Default generation during prototype |
| 18 | **Text-to-video (balanced)** | Kling 2.1 | Replicate | Alternative for quality comparison |
| 19 | **Text-to-video (premium)** | Veo 3 | Replicate | Used sparingly during prototype (cost) |
| 20 | **Regional video editor** | Wan 2.2 VACE | Replicate (ali-vilab/vace) | Mask + anchor frame → regionally-edited video (core) |
| 21 | **Global restyle** | Runway Aleph | Replicate | Stylistic full-frame v2v |
| 22 | **Subject LoRA** | Per-clip LoRA trainer | Replicate (ostris/flux-dev-lora-trainer or equivalent) | Identity lock; trained at edit time |

### Verification & QA

| # | Role | Suggested model | Where served | What it does |
|---|------|----------------|--------------|--------------|
| 23 | **VLM reward judge** | VideoScore | *Deferred* | GPT vision judge used instead in prototype |
| 24 | **Drift detector** | DINOv2 patch-cosine | Replicate (embeddings) + server-side cosine | Flags per-frame artifacts |
| 25 | **Flow consistency** | RAFT | *Deferred* | Defer; re-enable in commercial wrap |

### Audio & speech

| # | Role | Suggested model | Where served | What it does |
|---|------|----------------|--------------|--------------|
| 26 | **Transcription** | OpenAI Whisper | OpenAI | Audio → text for captions |

### Conditional / post-processing

| # | Role | Suggested model | Where served | What it does |
|---|------|----------------|--------------|--------------|
| 27 | **Temporal smoother** | FlowVid / RAVE | *Deferred* | Only wire up if flicker blocks a demo |

### Classical (non-ML)

| # | Role | Tool | Where it runs | What it does |
|---|------|------|--------------|--------------|
| 28 | **Shot detection** | PySceneDetect | Trigger.dev Python container | Split multi-shot footage into shot list |
| 29 | **Deterministic edits** | ffmpeg (fluent-ffmpeg) | Trigger.dev workers | trim, speed, captions, music, text overlay, grade, aspect ratio, concat |

### Serving summary for the prototype

- **OpenAI API:** 8 LLM roles + Whisper transcription (9 calls)
- **Replicate API:** all visual and generative models (~13 model slots actively used)
- **Trigger.dev containers:** ffmpeg and PySceneDetect (2 Node/Python workers)
- **Vercel:** web app + API routes for orchestration
- **Supabase:** storage + Postgres + Realtime (no Auth)
- **Deferred to commercial wrap:** SAM2Long, Cutie, VideoScore, RAFT, FlowVid, fly.io GPU self-hosting, multi-vendor fallback, keep-warm cron

The central claim of the prototype: **orchestration across these lines is the product**, not any single one of them. If the integration hits the reliability bar on eval, commercialize. If not, we learn which component failed and iterate.

## Appendix D — Accounts & Credentials

### Status

| Service | Status | Notes |
|---------|--------|-------|
| **OpenAI** | ✓ Ready | Existing personal API key (owner: project lead) |
| **Supabase** | ✓ Ready | Existing account; create a new project for VideoCursor prototype |
| **Trigger.dev** | ⏳ To set up | Free tier sufficient for prototype volume |
| **Replicate** | ⏳ To set up | Required for all visual/generative models; bind credit card; budget ~$1,250 for 500 test video runs per §16 |
| **Vercel** | ⏳ Confirm | For hosting Next.js app; free tier fine during prototype |

### Environment variables (`.env.local`)

```
# LLM + speech
OPENAI_API_KEY=

# All visual + generative models
REPLICATE_API_TOKEN=

# Data + storage + realtime (no Supabase Auth)
SUPABASE_URL=
SUPABASE_ANON_KEY=
SUPABASE_SERVICE_ROLE_KEY=

# Long-running job queue (ffmpeg, PySceneDetect, Replicate polling)
TRIGGER_SECRET_KEY=
TRIGGER_PROJECT_ID=
```

### Not required for prototype

- No Stripe (no billing)
- No Google OAuth / magic-link provider (no auth)
- No fly.io / Modal / Runpod (no self-hosted GPUs)
- No Sentry / PostHog keys until post-prototype

### Cost sinks to watch during prototype

- **Replicate** is the dominant line item — Wan VACE and Kling runs add up fast during eval. Set a daily spend cap on the Replicate account.
- **OpenAI** — GPT vision verification calls are the surprise cost; cheap per call but thousands of calls add up during an eval run. Set a monthly soft limit.
- **Supabase** — free tier covers all prototype needs; watch storage if test video library grows past a few GB.
- **Trigger.dev** — free tier should cover; upgrade only if monthly runs exceed limits.

## Appendix E — Orchestration & Prompts

The chat surface is the entire UI. Every user action flows through OpenAI GPT-4o / GPT-5 tool use. This appendix defines the tool contract, the sub-agent prompts, the streaming protocol, and the error-recovery behavior.

### E.1 — System prompt (primary orchestrator)

```
You are VideoCursor, a video-editing copilot. The user has one active video, {video_url}
({duration_s}s, {aspect_ratio}, {n_shots} shots, transcript available). Recent content
summary: {describe_video_output}. Version tree has {n_versions} prior versions.

Your job is to fulfill the user's edit request by choosing and invoking tools. You are
the ONLY interface to the editing engine. The user cannot click anything outside the chat
to trigger an edit.

ROUTING
- Object-level change (color, material, swap, remove, insert, background) → edit_region.
- Global style transform ("make it anime", "cinematic grade") → restyle.
- Duration, format, captions, overlays, music, speed, grade, concat → deterministic tools.
- Ambiguous request → ask ONE clarifying question, or call describe_video first.
- Request references an object that may or may not be in the clip → call describe_video
  before assuming.

PLANNING
- Multi-step requests: announce the plan in one sentence, then execute in order.
- Deterministic ops first, generative ops last (cheaper and faster signals first).
- Never run two long generative jobs without a chat progress update between them.

EXECUTION
- For long-running tools (>10s), emit streaming stage updates to chat as the tool reports
  progress. Format: "✓ {stage} done" or "{stage}… {pct}%".
- Do not fabricate progress. Only emit stage updates the tool actually returns.
- After a tool completes, state the outcome in one short sentence.

VERIFICATION
- edit_region and restyle auto-verify internally and auto-retry once on failure. You do
  not need to manually invoke verify_edit.
- If a tool returns {status: "failed"} after retry, say so and propose one concrete next
  step (re-prompt with stronger instruction, accept a reference image, or skip).

REFERENCE IMAGES
- If the user attaches a reference image, pass its URL to the tool's reference_image_url
  field when relevant (edit_region, insert_object, restyle).

TONE
- Short, direct, no filler. Do not apologize for normal latency; edits take 1-3 minutes
  and the user knows this.
```

### E.2 — Tool schemas (full set)

Written in TypeScript-style pseudo-JSON for readability. In code these map 1:1 to OpenAI tool-use schemas.

#### Intelligence tools (fast, usually called before a primary tool)

```ts
{
  name: "describe_video",
  description: "Summarize the visual content of a video by running GPT-4o vision over sampled keyframes. Returns a 2-4 sentence description, list of prominent objects, and per-shot summary if multi-shot.",
  latency: "2-5s",
  input: {
    video_id: "string",
    detail: "'brief' | 'full' — default 'brief'"
  },
  output: {
    summary: "string",
    objects: "array<string>",
    shots: "array<{index, start_s, end_s, summary}>"
  },
  error_modes: ["video_not_found", "vision_api_failed"]
}

{
  name: "scene_detect",
  description: "Split a video into shots using PySceneDetect. Stores shot metadata on the video record.",
  latency: "1-3s",
  input: { video_id: "string" },
  output: { shots: "array<{index, start_s, end_s, thumbnail_url}>" },
  error_modes: ["codec_unsupported"]
}

{
  name: "transcribe",
  description: "Transcribe audio via Whisper. Returns word-level timestamps used by add_captions.",
  latency: "3-10s",
  input: { video_id: "string", language: "string? default 'auto'" },
  output: { transcript: "string", words: "array<{word, start_s, end_s}>" },
  error_modes: ["no_audio_track", "whisper_api_failed"]
}

{
  name: "mask_object",
  description: "Generate a per-frame mask for an object described in text. Runs Florence-2 grounding + SAM2 + matting. Returns mask asset + quality score. Called automatically inside edit_region; rarely called directly.",
  latency: "5-15s",
  input: {
    video_id: "string",
    object_description: "string",
    shots: "array<int>? — defaults to all shots"
  },
  output: {
    mask_id: "string",
    mask_url: "string",
    quality_score: "number 0-1",
    coverage_frames: "int"
  },
  error_modes: ["object_not_found", "low_confidence_mask", "sam2_api_failed"]
}

{
  name: "extract_scene_graph",
  description: "Extract structured physical scene understanding from a video: depth map, lighting direction + color temp, ground plane, recommended placement coords for a proposed inserted object. Required precursor to edit_region with mode='insert' or mode='replace_background'. Called automatically inside edit_region for those modes; rarely called directly.",
  latency: "8-15s",
  input: {
    video_id: "string",
    proposed_object_description: "string? — if provided, GPT recommends placement for this object"
  },
  output: {
    depth_map_url: "string",
    camera: "{motion: string, angle: string}",
    ground_plane: "{y_horizon_px: int, normal: [x,y,z]}",
    lighting: "{key_direction: string, color_temp_k: int, hardness: 'soft'|'hard', shadow_offset_px: [x,y]}",
    recommended_placement: "{x_pct: int, y_pct: int, depth_order: string, scale_relative_to_frame: number}"
  },
  error_modes: ["depth_api_failed", "vision_api_failed"]
}

{
  name: "verify_edit",
  description: "Compare an edited video to its parent and the original instruction. Runs DINOv2 patch-drift + GPT-4o vision judge. Returns accept/reject + score. Called automatically after edit_region and restyle; rarely called directly.",
  latency: "3-8s",
  input: {
    edited_video_id: "string",
    parent_video_id: "string",
    instruction: "string",
    mask_id: "string?"
  },
  output: {
    verdict: "'pass' | 'fail'",
    score: "number 1-5",
    notes: "string — what the judge observed"
  },
  error_modes: ["vision_api_failed"]
}
```

#### Generation

```ts
{
  name: "generate_video",
  description: "Generate a video from a text prompt. Defaults to Wan 2.2 on Replicate. Kling 2.1 and Veo 3 are selectable for higher quality at higher cost.",
  latency: "60-180s",
  input: {
    prompt: "string",
    duration_s: "number default 8 — max 12 for prototype",
    aspect_ratio: "'9:16' | '1:1' | '16:9' | '4:5' default '9:16'",
    model: "'wan-2.2' | 'kling-2.1' | 'veo-3' default 'wan-2.2'",
    reference_image_url: "string?"
  },
  output: { video_id: "string", video_url: "string", thumb_url: "string" },
  streaming: "emits {stage: 'queued' | 'generating' | 'downloading', pct?}",
  error_modes: ["model_cold_start_timeout", "replicate_rate_limit", "content_policy_block"]
}
```

#### KARD editing (generative, long-running)

```ts
{
  name: "edit_region",
  description: "Change a specific object or region (recolor, swap, remove, insert, background replace). Full KARD pipeline. Pixels outside the mask are preserved exactly. Auto-verifies and retries once.",
  latency: "60-180s",
  input: {
    video_id: "string",
    object_description: "string — what to find",
    instruction: "string — what to change",
    mode: "'recolor' | 'swap' | 'remove' | 'insert' | 'replace_background' default 'recolor'",
    reference_image_url: "string?",
    shots: "array<int>?",
    preserve: "string? — explicit preservation targets"
  },
  output: {
    video_id: "string",
    video_url: "string",
    verify_score: "number 1-5",
    retried: "boolean"
  },
  streaming: "emits {stage: 'masking' | 'scene_graph' | 'keyframe_edit' | 'propagating' | 'verifying' | 'retrying' | 'compositing'}. scene_graph stage runs only for mode='insert' or 'replace_background'.",
  error_modes: ["mask_failed", "scene_graph_failed", "keyframe_edit_failed", "vace_failed", "verification_failed_after_retry"]
}

{
  name: "restyle",
  description: "Apply a global stylistic transformation (cinematic, anime, claymation, film grain, etc.) via Runway Aleph. Full-frame v2v. Less precise than edit_region, used only for stylistic changes.",
  latency: "60-180s",
  input: {
    video_id: "string",
    style_instruction: "string",
    strength: "'subtle' | 'balanced' | 'strong' default 'balanced'",
    reference_image_url: "string?"
  },
  output: { video_id: "string", video_url: "string", verify_score: "number 1-5" },
  streaming: "emits {stage: 'submitting' | 'generating' | 'verifying'}",
  error_modes: ["aleph_api_failed", "verification_failed"]
}
```

#### Deterministic (ffmpeg + Whisper, fast)

```ts
{
  name: "trim",
  description: "Trim a video to a time range.",
  latency: "1-3s",
  input: { video_id: "string", start_s: "number", end_s: "number" },
  output: { video_id: "string", video_url: "string" }
}

{
  name: "change_speed",
  description: "Speed up or slow down a video. Audio pitch preserved by default.",
  latency: "2-5s",
  input: { video_id: "string", speed: "number — 0.25 to 4.0", preserve_pitch: "boolean default true" },
  output: { video_id: "string", video_url: "string" }
}

{
  name: "concat",
  description: "Concatenate multiple videos in order. All must share aspect ratio and codec.",
  latency: "2-5s",
  input: { video_ids: "array<string>" },
  output: { video_id: "string", video_url: "string" }
}

{
  name: "split",
  description: "Split a video at one or more timestamps.",
  latency: "1-3s",
  input: { video_id: "string", split_points_s: "array<number>" },
  output: { video_ids: "array<string>" }
}

{
  name: "add_captions",
  description: "Burn in captions using a chosen style. Calls transcribe internally if transcript not cached.",
  latency: "5-15s",
  input: {
    video_id: "string",
    style: "'bold_yellow' | 'subtle_white' | 'karaoke' | 'tiktok' default 'tiktok'",
    position: "'top' | 'center' | 'bottom' default 'bottom'",
    max_words_per_line: "int default 6"
  },
  output: { video_id: "string", video_url: "string" }
}

{
  name: "add_text_overlay",
  description: "Add a text overlay (hook, CTA, lower-third) with animation.",
  latency: "2-5s",
  input: {
    video_id: "string",
    text: "string",
    start_s: "number",
    end_s: "number",
    position: "'top' | 'center' | 'bottom' | {x, y}",
    style: "'hook' | 'cta' | 'lower_third' | 'minimal' default 'hook'",
    animation: "'fade' | 'slide_up' | 'pop' default 'fade'"
  },
  output: { video_id: "string", video_url: "string" }
}

{
  name: "add_music",
  description: "Add background music from the royalty-free library, auto-ducked under voice.",
  latency: "3-8s",
  input: {
    video_id: "string",
    vibe: "'upbeat' | 'chill' | 'cinematic' | 'hype' | 'corporate' | 'trap' | 'lofi'",
    volume_db: "number default -12",
    duck_voice: "boolean default true"
  },
  output: { video_id: "string", video_url: "string", track_name: "string" }
}

{
  name: "add_sfx",
  description: "Add a sound effect (whoosh, impact, sub-bass boom) at a timestamp.",
  latency: "2-4s",
  input: {
    video_id: "string",
    sfx: "'whoosh' | 'impact' | 'sub_bass' | 'riser' | 'click' | 'pop'",
    at_s: "number",
    volume_db: "number default -6"
  },
  output: { video_id: "string", video_url: "string" }
}

{
  name: "color_grade",
  description: "Apply a LUT preset.",
  latency: "2-5s",
  input: {
    video_id: "string",
    preset: "'warm' | 'teal_orange' | 'film' | 'mute' | 'high_contrast' | 'noir'"
  },
  output: { video_id: "string", video_url: "string" }
}

{
  name: "change_aspect_ratio",
  description: "Reframe to target aspect ratio. Tracking-aware reframe available for vertical repurposing.",
  latency: "3-10s (fast crop) or 30-60s (tracking reframe)",
  input: {
    video_id: "string",
    target: "'9:16' | '1:1' | '16:9' | '4:5'",
    mode: "'crop' | 'pad' | 'tracking_reframe' default 'crop'",
    focal_subject: "string? — used when mode='tracking_reframe'"
  },
  output: { video_id: "string", video_url: "string" }
}

{
  name: "export_video",
  description: "Produce a download-ready MP4 or WebM at target format.",
  latency: "3-10s",
  input: {
    video_id: "string",
    container: "'mp4' | 'webm' default 'mp4'",
    aspect_ratio: "'9:16' | '1:1' | '16:9' | '4:5' default 'source'",
    max_width: "int default 1080",
    bitrate_kbps: "int default 8000"
  },
  output: { download_url: "string", size_mb: "number" }
}
```

### E.3 — Sub-agent prompts

Five specialized prompts used inside tool handlers or by the orchestrator for specific sub-tasks. All use GPT-4o / GPT-5 vision where vision is needed.

#### E.3.1 — Intent structurer
Used inside `edit_region` to convert the orchestrator's free-form `instruction` into a structured KARD spec.

```
Input: instruction (string), object_description (string), optional reference_image_url.
Output JSON:
{
  edit_class: "color" | "material" | "identity_swap" | "removal" | "insertion" | "bg_replace",
  target_attribute: "string — what specifically changes (e.g. 'hue', 'cut', 'presence')",
  target_value: "string — the new state (e.g. 'green', 'leather', 'absent')",
  preserve_attributes: "array<string> — what must stay (e.g. ['shape', 'lighting'])",
  confidence: "number 0-1",
  requires_reference: "boolean — true if instruction is semantically ambiguous without visual"
}

Be terse. Do not rewrite the instruction; extract structure from it.
```

#### E.3.2 — Vision describer
Powers `describe_video`.

```
You are describing a video for an editing copilot. Given {n} keyframes sampled evenly,
produce:

1. A 2-4 sentence plain-English summary (who/what/where, mood, notable motion).
2. A list of prominent objects that could be targets of an edit (e.g. "red jacket",
   "coffee cup", "neon sign"). Prefer specific over generic ("red jacket" not "clothing").
3. If multiple shots, a one-line summary per shot.

Avoid interpretation. Describe, don't narrate.
```

#### E.3.3 — Vision verifier
Powers `verify_edit`.

```
You are judging whether a video edit was successful. You are shown:
- The original keyframes (sampled from the source video)
- The edited keyframes (sampled from the edit output at matching timestamps)
- The user's instruction: {instruction}
- The masked region (optional): {mask_preview_url}

Score 1-5:
5 — Edit applied cleanly, nothing unintended changed, temporally consistent.
4 — Edit applied, minor artifact or slight inconsistency, shippable.
3 — Edit partially applied OR acceptable with visible issues.
2 — Edit barely applied OR significant unintended changes.
1 — Edit failed OR clip is broken.

Auto-retry threshold: <4. Respond with strict JSON:
{ "score": int 1-5, "notes": "one sentence on what you saw", "verdict": "pass"|"fail" }

verdict="pass" if score >= 4, "fail" otherwise.
```

#### E.3.4 — Best-of-N judge
Used only when best-of-N is enabled (deferred in prototype, active post-prototype).

```
You are picking the better of two video edits. Both attempted the same instruction
{instruction} on the same source clip. You see keyframes from candidate A and candidate B.

Pick the one that:
1. More faithfully applied the instruction.
2. Has fewer artifacts (flicker, bleed, identity drift).
3. Preserves the original subject better outside the edit target.

Respond:
{ "winner": "A" | "B", "reason": "one sentence" }
```

#### E.3.5 — Clarifier
Invoked by the orchestrator when the user's request is ambiguous.

```
The user said: "{user_message}"
Video content: {describe_video_summary}
Detected ambiguity: {ambiguity_reason}

Ask ONE short question that, when answered, resolves the ambiguity. No preamble. No
hedging. Concrete and specific. Examples:

- "Which cup — the one on the desk or the one in her hand?"
- "Make the jacket a solid green, or keep its pattern and tint it green?"
- "Trim the first 3 seconds, or the last 3?"
```

### E.4 — Streaming protocol

Long-running tools emit a stream of events. The orchestrator transforms these into chat lines. Protocol is JSON over Server-Sent Events (or Supabase Realtime channel).

Event shape:
```ts
{
  job_id: string,
  tool_name: string,
  event: "started" | "stage" | "progress" | "completed" | "failed" | "retrying",
  stage?: string,     // e.g. "masking", "keyframe_edit", "propagating"
  pct?: number,       // 0-100 if computable
  message?: string,   // short human-readable line
  payload?: object    // tool-specific (e.g. {mask_quality: 0.91})
}
```

GPT translates to chat lines by mapping `stage` → one-line status. Example for `edit_region`:

```
event: started            → GPT: "On it — editing takes about 90 seconds."
event: stage "masking"    → "Masking jacket…"
event: stage "keyframe_edit" → "Editing reference frame…"
event: stage "propagating" → "Propagating through video…"
event: stage "verifying"  → "Checking the result…"
event: retrying           → "First pass wasn't clean enough — retrying once."
event: completed          → "Done — shipped as v{n}."
event: failed             → GPT invokes error-recovery playbook (E.5).
```

Rule: GPT never fabricates a stage. Only translates real events.

### E.5 — Error recovery playbook

When a tool returns `{status: "failed"}` or throws, GPT follows this playbook.

| Error mode | GPT response template |
|------------|----------------------|
| `object_not_found` (mask_object) | "I couldn't find '{object}' in the clip. Can you describe it differently, or click it in the player?" |
| `low_confidence_mask` | "The mask for '{object}' looks shaky — there might be ambiguity. Want me to try anyway, or describe the object more specifically?" |
| `verification_failed_after_retry` (edit_region) | "Two passes and it's still not landing — can you add a reference image, or describe the change more precisely?" |
| `model_cold_start_timeout` | "Model is warming up — retrying in 20 seconds." (then retry once automatically) |
| `replicate_rate_limit` | "Hitting rate limits on the video API. Wait 30 seconds and try again." |
| `content_policy_block` | "That prompt got flagged by the model's content policy. Try rephrasing." |
| `no_audio_track` (transcribe) | "This clip has no audio, so captions aren't possible. Want to add text overlays instead?" |
| `codec_unsupported` | "This video format isn't supported. Can you re-export as H.264 MP4?" |
| Any other error | "Something went wrong: {error_message}. Want me to retry?" |

Never: apologize at length, speculate on causes, or retry silently more than once per tool call.

### E.6 — Worked conversation examples

#### Example 1 — Generate → trim → caption → export

```
USER: make me a 10s clip of a woman in a red jacket walking through tokyo at night,
      moody cinematic

GPT: Plan — generate the clip, then we can trim, caption, or edit.

  [tool_call: generate_video(prompt="a woman in a red jacket walking through tokyo
    at night, moody cinematic", duration_s=10, aspect_ratio="9:16", model="wan-2.2")]
  → streaming: queued → generating (12% … 85%) → downloading → completed
  → video_id: v1

GPT: Generated 10s clip. Ready to edit.

USER: trim the first 1.5 seconds and add bold yellow captions

GPT: Trimming first, then captioning.

  [tool_call: trim(video_id=v1, start_s=1.5, end_s=10)]
  → video_id: v2
  [tool_call: add_captions(video_id=v2, style="bold_yellow")]
  → streaming: transcribing → burning → completed
  → video_id: v3

GPT: Done — v3 is trimmed + captioned.

USER: export as mp4 9:16

GPT: [tool_call: export_video(video_id=v3, container="mp4", aspect_ratio="9:16")]
     → download_url: ...

GPT: Ready — [Download MP4].
```

#### Example 2 — Upload → auto-suggest → reframe + music

```
[USER uploads IMG_3421.mov]

GPT: [tool_call: scene_detect(video_id=v1)]
     → shots: 3
     [tool_call: describe_video(video_id=v1, detail="brief")]
     → "30-second handheld shot of a man cooking pasta in a kitchen, 16:9 horizontal"

GPT: Got it — 30s, 3 shots, horizontal. Want me to reframe to 9:16 and add chill
     background music?

USER: yes and caption it

GPT: Plan — reframe with subject tracking, captions, music. Reframe takes ~40s,
     captions ~10s, music ~5s.

  [tool_call: change_aspect_ratio(video_id=v1, target="9:16",
    mode="tracking_reframe", focal_subject="the man cooking")]
  → streaming: analyzing → tracking → rendering → completed
  → video_id: v2
  [tool_call: add_captions(video_id=v2, style="subtle_white")]
  → video_id: v3
  [tool_call: add_music(video_id=v3, vibe="chill", duck_voice=true)]
  → video_id: v4

GPT: Done — v4 is vertical, captioned, with chill backing track.
```

#### Example 3 — Ambiguous object → clarify → edit

```
USER: make the cup green

GPT: [tool_call: describe_video(video_id=v3, detail="brief")]
     → objects: ["coffee cup on desk", "red plastic cup in her hand", "mug in background"]

GPT: Which cup — the coffee cup on the desk, the red cup in her hand, or the mug in
     the background?

USER: the one in her hand

GPT: On it — editing takes about 90 seconds.

  [tool_call: edit_region(
    video_id=v3,
    object_description="the red plastic cup in her hand",
    instruction="make it green, keep the plastic material",
    mode="recolor")]
  → streaming: masking → keyframe_edit → propagating → verifying → completed
  → video_id: v4, verify_score: 4.4, retried: false

GPT: Done — shipped as v4. Cup is green.
```

#### Example 4 — Insert with Scene Graph Conditioning (the hard case)

```
USER: add a t-rex next to her, behind the tree

GPT: [tool_call: describe_video(video_id=v1, detail="brief")]
     → objects: ["woman with red jacket", "tree", "street background"]
     shots: 1

GPT: On it — inserts take about 2 minutes. I'll extract the scene's depth and
     lighting first so the t-rex sits behind the tree correctly and picks up the
     scene's warm lighting.

  [tool_call: edit_region(
    video_id=v1,
    object_description="empty region behind the tree",
    instruction="insert a photorealistic t-rex standing, scaled to match the woman's height, behind the tree",
    mode="insert")]
  → streaming: scene_graph (depth-anything v2 + GPT-4o vision)
    → recommended_placement: {x_pct: 55, y_pct: 40, depth_order: "mid-background behind tree", scale: 0.7}
    → lighting: {key: "upper-right", color_temp: 4800K, shadow_offset: [35, 8]}
  → streaming: masking (SAM2 on insertion region) → keyframe_edit (Flux Kontext + depth ControlNet)
  → streaming: propagating (Wan VACE with depth conditioning)
  → streaming: compositing (synthesized shadow from scene graph)
  → streaming: verifying ✓
  → video_id: v2, verify_score: 4.1, retried: false

GPT: Done — v2 has the t-rex behind the tree, matched to the scene's lighting.
     If the scale looks off, tell me "bigger" or "smaller" and I'll re-run.
```

### E.7 — Prompt caching & cost discipline

- System prompt + tool schemas are stable across a session — cache them on the OpenAI side using the Anthropic/OpenAI prompt cache where supported (saves ~60% of input tokens per turn).
- `describe_video` output is cached per-video and reused across tool calls in the same session.
- `scene_detect` output is cached per-video indefinitely.
- Mask outputs keyed by `(video_id, object_description)` — reuse if same object is edited repeatedly.

### E.8 — What this appendix does NOT specify

- Exact temperature / top_p per model call — tune empirically during Week 3.
- Retry policies at the HTTP layer — standard exponential backoff, handled in the Replicate/OpenAI client wrapper.
- Tool-call rate limits — implement per-user concurrency cap in the orchestrator (prototype: 2 long jobs concurrent, everything else serial).

These are implementation details resolved during build, not PRD decisions.
