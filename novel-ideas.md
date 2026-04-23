# Novel Ideas — VideoCursor

Scratchpad for novel product/technical ideas brainstormed during PRD work. Each ranked by **differentiation**, **buildability**, and **reliability impact**. Kept ideas move into PRD when ready; rejected ideas preserved here so future-us can reconsider when the landscape shifts.

---

## Committed to PRD

### 1. Scene-Graph Conditioning (COMMITTED → new KARD stage)

Before any insert, bg-replace, or physics-sensitive edit, extract a structured scene understanding pass: depth map, camera params, lighting direction, ground plane, occlusion order. Feed into Flux Kontext keyframe edit and Wan VACE propagation as ControlNet-style conditioning.

**Signals extracted:**
- Depth map — Depth-Anything v2 / Marigold
- Scene reasoning + recommended placement — GPT-4o vision
- Camera parameters — MASt3R / DUSt3R
- Lighting direction + color temp — GPT-4o vision
- Ground plane + shadow placement — derived from depth + lighting

**Why it matters:** insert-class edits fail today because diffusion has no explicit physics prior. Adding scene-graph conditioning lifts insert reliability from ~60% to ~75% first-try (estimate; validate on eval set). Dinosaur no longer floats like a sticker.

**Cost:** 8-15s added pre-edit. Mostly parallelizable with mask stage. All Replicate + OpenAI, no new infra.

**Competitor check:** Adobe Firefly, Runway, Pika, Luma — none of them extract structured scene graphs before editing. They rely on diffusion's implicit scene understanding. This is an under-exploited reliability lever.

---

## Top-ranked but deferred (post-prototype)

### 2. Preview-First Interaction

Before every $1.40 VACE run, generate a 3-second draft at 4-step LCM quality (LTX-Video distilled). Cost ~$0.01. User approves, adjusts placement, or re-prompts. Only then spend on full generation.

**Why novel:** nobody ships "commit-before-spend" for generative video. Runway/Pika/Luma commit full cost on every prompt.

**Why deferred:** adds UX complexity (preview→approve gate) that dilutes prototype focus. Revisit once core pipeline reliability is proven. Single biggest UX differentiator in this document.

**Tech:** LTX-Video 2B distilled, 4-step, 256p, on Replicate.

**Impact:** cuts ~40% of "wrong thing generated" failures. Cost savings: ~30-50% of eval-run spend.

**Commit trigger:** post-prototype commercial wrap week 1.

### 3. Agentic Plan-Cost Tradeoff UI

GPT orchestrator proposes 2-3 plans per complex request, each with cost/time/reliability estimate. User picks.

```
User: dinosaur chasing her
GPT: Three options:
  (a) Insert dinosaur + motion re-sim  — $4.00 / 4min / 60% reliable
  (b) Full regenerate from scratch     — $0.20 / 2min / lose actor
  (c) Keyframe insert + motion LoRA    — $2.00 / 3min / 75% reliable
  Which?
```

**Why novel:** every competitor hides the model economics. Exposing them turns editing into conversation about tradeoffs.

**Why deferred:** needs mature cost instrumentation + reliability telemetry per edit class. Prototype doesn't have this yet; commercial wrap will.

**Commit trigger:** after 500+ eval runs give per-edit-type reliability numbers we trust.

### 4. Cinematic DSL (forward + reverse)

Compact vocabulary: `shot: "close-up"`, `lens: "35mm"`, `motion: "dolly-in"`, `mood: "tension"`. Fine-tune a small model to map DSL → control signals (depth + motion + color grade).

- **Forward:** user speaks DPs' language, system translates to generation parameters
- **Reverse:** upload clip → extract DSL → apply to target clip (structured "make mine look like this")

**Why novel:** consumer tools use vibes prompts ("make it cinematic"). No SaaS exposes structured cinematography primitives. Serves semi-pro / agency users who actually know the vocabulary.

**Why deferred:** requires a small fine-tune + vocabulary design. 2-4 week effort, not a prototype line item.

**Commit trigger:** when we want to move upmarket toward agency / pro-adjacent users.

### 5. Community Subject LoRAs

Users opt-in to publish per-clip subject LoRAs. Later users reuse "this anime-style girl", "this corporate presenter look", "this sneaker product shot style". Network effect on reliability — reused LoRAs are battle-tested.

**Why novel:** Adobe won't do this (copyright optics, Getty-aligned). Lean startup can — Civitai proves appetite exists for image LoRAs; video LoRAs are next.

**Why deferred:** needs multi-user auth, marketplace UI, moderation, revenue-share model. Pure commercial-wrap territory.

**Commit trigger:** 1000+ paying users — network effect only matters at scale.

---

## Moonshot (6-12 month horizon)

### 6. World Model Edits via 4D Gaussian Splatting

Reconstruct the video as a 4D Gaussian Splat scene (DUSt3R + dynamic Gaussians). Edits happen in 3D, not 2D:
- "Add dinosaur" → place in 3D scene → render back to video
- "Change sky" → modify skybox primitive → render
- "Move camera" → move virtual camera → render new POV
- "Change lighting" → adjust scene lights → render

**Why novel:** every current AI video editor operates on 2D pixels. 3D-native edits give perfect physics, occlusion, lighting, parallax for free because they're handled by the renderer, not diffusion.

**Why deferred:** research-grade today. Latency is minutes per scene rebuild; quality on handheld footage is mixed. Dropping fast — worth tracking.

**Research pointers:** Instruct-NeRF2NeRF, 4D-GS, Dynamic Gaussians, GaussianEditor, Instruct-4D-to-4D, GScene.

**Commit trigger:** when monocular 4DGS reconstruction runs under 60s on a T4 with stable quality on handheld footage. ~6-12 months based on current research pace.

**Strategic note:** this is the endgame architecture. Everything above is transitional. The winner of AI video editing long-term is whoever productionizes 3D-native editing first. Worth allocating one engineer to track the research even during prototype.

---

## Considered and rejected (for now)

### 7. Temporal Undo Anywhere

Every frame of every version addressable. "Use frame 12 of v4's lighting with frame 30 of v2's subject". Per-frame mixing.

**Why rejected:** complexity vs. demand mismatch. Version tree at whole-clip granularity covers 95% of use. Fine-grained temporal patching has edge-case value but requires frame-indexed storage + complex UI. Revisit if power users request it.

### 8. Editable Rendering (Unreal-engine approach)

Treat every generated video as an auto-generated scene graph + shader stack, re-rendered on every edit. No flat MP4s — everything parametric.

**Why rejected:** massive backend shift. Every other approach above is a bolt-on to diffusion; this is a replacement paradigm. Too radical for a startup prototype. Also overlaps heavily with #6 World Model Edits — if we go that direction, this becomes the same idea.

**Revisit trigger:** after shipping World Model Edits (#6), consider this as the natural product extension.

### 9. Multimodal Intent (sketch + voice + chat)

Drag a rough mark on the frame to indicate "dinosaur goes here", speak its name, chat description. Three-modal intent capture.

**Why rejected:** nice UX, but chat+reference-image already captures 90% of intent scenarios. Sketching on video frames adds complexity for marginal gain. Voice input is a v2+ concern.

**Revisit trigger:** mobile app where typing is expensive. Voice + sketch becomes primary. Not prototype territory.

### 10. Retrocausal Editing (solve-for-ending)

User specifies the last frame (image or description). System generates the video *toward* that ending. Technically: first-frame + last-frame VACE supports this, rarely exposed as UX.

**Why rejected:** niche. Most creators describe forward intent, not endings. Could add as a single tool (`generate_to_ending`) behind a power-user flag without committing product direction to it.

**Revisit trigger:** if hook-first short-form content demands it (TikTok's "keep watching for the end" pattern).

---

## Meta-observation

The brainstorm surfaced a clear **architectural hierarchy**:

1. **Today's industry:** 2D diffusion with text prompts (Runway, Pika, Luma, Adobe Firefly)
2. **Our immediate upgrade:** 2D diffusion + scene-graph conditioning + preview-first + LLM orchestration (idea #1, #2, #3, #4)
3. **Near-term moat:** Community-tuned LoRAs + cinematic DSL (idea #4, #5)
4. **Endgame:** 3D-native editing via 4D Gaussian Splatting (idea #6, #8)

Every layer is independently shippable and additive. The product plan should explicitly sequence them: prototype proves layer 2, commercial wrap builds layer 3, long-term R&D targets layer 4.

---

## Review cadence

Revisit this doc:
- End of every prototype week (new learnings shift priorities)
- On any competitor launch (if Runway ships preview-first, our #2 lead narrows)
- When a research paper lands that changes the cost curve on any idea
