# LORA track — pinned models + operational notes

## Pinned Replicate model (LORA-1)

- **Trainer:** `ostris/flux-dev-lora-trainer`
- **Version:** `e440909d3512c31646ee2e0c7d6f6f4923224863a6a10c494606e79fb5844497`
- Declared in `lib/lora/constants.ts`. Update deliberately; verify Flux Kontext
  compatibility with KARD-4 before changing the hash.
- Training output is `"<destination_owner>/<destination_name>:<version_hash>"`,
  written to `loras.replicate_model_version`.

## Destination model

`trainLora()` needs a Replicate `destination` (`owner/name`) to publish the
resulting LoRA version into. The trainer ensures the model exists (private,
`gpu-t4`) and submits the training there. Owner must be a Replicate account
the service token can push to — production deploys should set
`REPLICATE_OWNER` in the environment and let `trigger/train-lora.ts` derive
`"<owner>/videocursor-lora-<videoId>-<subjectHash>"`. The orchestrator
(ORC-3+) is responsible for passing `destination` into the task.

`REPLICATE_OWNER` is intentionally **not** in `lib/env.ts`'s zod schema — the
env contract is frozen at SETUP-3. The Trigger.dev task will read
`process.env.REPLICATE_OWNER` directly when LORA-2 wires live runs.

## Storage layout

Training zips live under the frozen `videos` bucket at:

```
videos/lora/{video_id}/{subject_hash}.zip
```

- `subject_hash = sha256(video_id + " " + normalized subject_description)`
  (`lib/lora/subject-hash.ts`)
- Keyed so LORA-4 can reuse the same artifact across edits and LORA-2 can
  replay latency evals against identical inputs.
- Uploaded via `lib/storage.ts#uploadObject`; signed for training with the
  `playback` TTL (1h) — training completes before the URL expires.

## Pipeline (LORA-1)

`trigger/train-lora.ts` is the only entrypoint for training. The dispatcher
(ORC-3+) schedules it; handlers never block the API route.

```
TrainLoraPayload
  ├─ selectKeyframeTimestamps(duration_s, N=16)  // pure
  ├─ extractKeyframesFromUrl(video_url, ts[])    // @ffmpeg-installer/ffmpeg
  ├─ packFramesZip(frames)                       // jszip
  ├─ uploadObject("videos", "lora/…/…zip", buf)  // lib/storage.ts
  ├─ getSignedUrl(...)                           // 1h TTL
  ├─ trainLora({ zipUrl, destination })          // Replicate trainings.create + poll
  └─ updateLora({ status, replicate_model_version, training_seconds })
```

The `loras` table row is inserted at `status='training'` up front so the
`jobs.stage_logs_json` stream carries a stable id; final status lands in the
update.

## What LORA-1 did **not** ship

- Live end-to-end training run. That belongs to LORA-2 (`docs/eval/lora-latency.md`).
- Parallel invocation inside KARD (LORA-3, blocked on KARD-2).
- Cache short-circuit (LORA-4, blocked on DB-4 repo hardening).
- Webhook-based training progress. We poll every 4 s; webhooks would halve
  tail latency but require ORC-4 broadcast plumbing. Punted.

## Gotchas for the next agent

- `@ffmpeg-installer/ffmpeg` ships a prebuilt binary for the host arch. Runs
  fine under Node on Trigger.dev; no extra build extension needed.
- `ensureDestinationModel` is idempotent. First training for a `(video,
  subject)` pair creates the model; subsequent trainings (LORA-4 cache miss
  after invalidation) reuse it.
- `replicate.trainings.get` status set is `{starting, processing, succeeded,
  failed, canceled}`. Treat anything not in `{succeeded}` as failure —
  `canceled` shouldn't happen unless a human cancels from the dashboard.
