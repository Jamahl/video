# LoRA training latency — PRD Appendix B Q1

_Awaiting live run._ This file is regenerated in place by the eval harness:

```sh
RUN_LIVE=1 REPLICATE_OWNER=<replicate-account> pnpm eval:lora
```

Until the first run lands, the numbers below are intentionally blank — the
checked-in scaffold exists so the LORA-2 PR cites a concrete file path the
go/no-go decision gets written into.

## What the harness does

For each clip in `evals/lora-manifest.json` (default 5 clips — swap in
production fixtures as they seed):

1. **Cold run** — full pipeline: extract keyframes → zip → upload to
   `videos/lora/{id}/{hash}.zip` → Replicate `trainings.create` + poll.
   Records wall clock + Replicate-reported training seconds.
2. **Warm run** — rerun with identical `(video_id, subject_description)`.
   The cache short-circuit in `lib/lora/train-subject.ts` must return
   `cached=true` in under 3 s; otherwise the LORA-4 pre-wire is broken.

Then it computes:

- median + p90 + min + max of cold wall time
- deferral verdict vs the **60 s** PRD Appendix B Q1 budget
  (`LATENCY_BUDGET_SECONDS` in `lib/lora/constants.ts`)
- hard fail if any clip exceeds the **20-minute** ceiling
  (`HARD_CEILING_MS` in `scripts/eval-lora-latency.ts`)

## Decision protocol

- **median ≤ 60 s** → green; LORA-3 parallel invocation proceeds; KARD-3
  keeps `ENABLE_LORA=1` by default.
- **median > 60 s** → the harness stamps a "Deferral recommendation"
  section into this file and the LORA-2 PR flips `ENABLE_LORA=0` for the
  Week-3 recolor gate. KARD-3 (parallel invocation) still lands code-wise,
  but the stage is flagged off until we shrink the trainer or migrate to a
  self-hosted GPU.

This is the explicit go/no-go signal the LORA-2 brief demands — silently
absorbing the budget blow is banned by `TASKS.md` track rules.

## Cache-reuse (LORA-4 pre-wire)

`trainSubjectLora` already consults `findLoraBySubjectHash` before doing any
work. The warm-run column of the generated per-clip table is the in-repo
assertion that the cache short-circuit works end-to-end against live
Supabase.

**Still open for LORA-4:** KARD-2 is what actually calls into the trainer
from the pipeline. When KARD-2 merges, LORA-4 moves the cache lookup up one
level so the KARD planner short-circuits before dispatching the training
job at all — saving the insert/update RTT. The current implementation is
correct but wastes one DB round-trip on every cache hit.
