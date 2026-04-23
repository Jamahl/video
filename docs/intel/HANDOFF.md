# INTEL track handoff

Branch: `track/intel`
Last commits:
- `815d923` INTEL-4 verify_edit
- `645278c` INTEL-3 transcribe
- `2117f4e` INTEL-2 scene_detect
- `b695a76` INTEL-1 describe_video

## What shipped

All four INTEL tools land behind a single DI shape and share one error type
(`IntelError` with `code ∈ video_not_found | vision_api_failed | no_audio_track
| whisper_api_failed | codec_unsupported | ffmpeg_failed`). Handlers validate
against the frozen `lib/tools/schemas.ts` zod inputs and never touch ORC / jobs
state — the dispatcher owns that surface.

### INTEL-1 `describe_video`
- `lib/tools/describe-video.ts` — ffmpeg 4/8 keyframes → GPT-4o vision with
  `prompts/vision-describer.ts` → strict JSON `{summary, objects, shots}`.
- Cache: `writeShotMetadataCache` keyed by `describeVideoRequestHash`.
- Accuracy: 7/10 on synthetic lavfi fixtures (meets PRD ≥7/10).
- Docs: `docs/intel/describe-video-accuracy.md`.

### INTEL-2 `scene_detect`
- `lib/tools/scene-detect.ts` + `lib/intel/scene-detect.ts` — ffmpeg
  `select='gt(scene,0.3)',metadata=print` detector + shot bracketing + min
  shot length collapse.
- Per-shot midpoint thumbnails uploaded to `BUCKETS.thumbs` via
  `lib/storage#uploadObject`; signed URLs + storage keys persisted via
  `VideosRepo.setShots` → `videos.shot_metadata_json.shots`.
- Thumbnail failures are non-fatal; shot boundaries still land.

### INTEL-3 `transcribe`
- `lib/tools/transcribe.ts` + `lib/intel/audio.ts` — ffprobe probes for an
  audio stream (early `no_audio_track`), ffmpeg extracts mono 16kHz mp3 in
  a disposable temp dir, streams to OpenAI Whisper with
  `response_format='verbose_json'` + word + segment timestamps.
- Cache keyed by `transcribeRequestHash` (video + language + model + pipeline
  version).
- Live smoke: `say`-generated clip round-tripped exactly in ~2.4 s, 7 word
  timestamps.

### INTEL-4 `verify_edit`
- `lib/tools/verify-edit.ts` — paired 4-keyframe sampling at matched
  timestamps across the shared duration, GPT-4o vision with
  `prompts/vision-verifier.ts`, strict JSON parser validates 1-5 score and
  reconciles verdict (< 4 → fail) against the model's own answer.
- Mask preview URL resolved via an optional `resolveMaskPreviewUrl` deps
  hook (MASK track owns the lookup when it ships).
- Live smoke: red→green scored 5/pass in 2.7 s; red→mandelbrot scored
  1/fail in 32 s.

## Shared helpers

- `lib/intel/keyframes.ts` — `sampleKeyframes`, `sampleFrameAt`,
  `probeDurationSeconds`, `evenlySpacedTimestamps`.
- `lib/intel/audio.ts` — `hasAudioTrack`, `extractAudio`.
- `lib/intel/scene-detect.ts` — `detectShots`, `cutsToShots`,
  `parseSceneMetadata`.
- `lib/intel/request-hash.ts` — `describeVideoRequestHash`,
  `transcribeRequestHash` + versioned pipeline tags.
- `fixtures/intel-describe/` — 10 synthetic lavfi clips + manifest.
- `scripts/intel/preload-server-only.cjs` — lets tsx-driven scripts import
  server-only modules without tripping the sentinel. Mirrors the vitest
  alias.

## Repo dependency notes

- INTEL-1 shipped `lib/repo/videos.ts` as a stub; DB-4 merged a richer
  version and the two were reconciled during merge into a single file that
  exports: `createVideo`, `getVideo`, `listByProject`, `listChildren`,
  `setStorageKey`, `updateVideo`, `insertVideo`, plus the `VideosRepo`
  interface + `defaultVideosRepo()` + `memoryVideosRepo` (in
  `lib/tools/describe-video.ts`). There are two duplicate `VideosRepo`
  interface declarations near the end of the file — TS merges them so
  typecheck passes, but DB-4 can clean up when convenient.

## Deviations from the briefs (surfaced)

1. **INTEL-2 runtime.** Original boss brief required Trigger.dev Python +
   PySceneDetect; latest user guidance pivoted to ffmpeg-in-Node. Interface
   matches PRD §E.2 so a Python impl can swap in later without changing
   consumers.
2. **INTEL-4 contract.** User's latest spec asked for
   `{original_frame_url, edited_frame_url, mask_preview_url?,
   edit_description}` in and `{score 0-1, passed, reasoning}` out. Kept the
   frozen `verifyEditInput` (video IDs + instruction + mask_id) and the PRD
   `{verdict, score 1-5, notes}` output per AGENT_WORKFLOW §10.1 — the
   ORC dispatcher and vision-verifier prompt both depend on the frozen
   shape. If a different wire shape is wanted, ship it via a handoff so
   ORC, EVAL, and VER stay aligned.

## Downstream consumers

- ORC / KARD: `verify_edit` returns `{verdict, score, notes}`. Auto-retry
  fires on `verdict === 'fail'`. Retry cap (1) lives in the dispatcher.
- DET `add_captions`: reads the `transcribe` cache before calling the API.
- KARD shot selection: reads `shot_metadata_json.shots` written by
  `scene_detect`.
- SG-2: reads `describe_video` output for scene reasoning prompts.
- MASK-4+: when a mask URL lookup ships, wire it into `verify_edit` via
  `resolveMaskPreviewUrl`.

## Verification

`pnpm typecheck && pnpm lint && pnpm test && pnpm build` all green on the
last merge from main (`main` at time of INTEL-4 commit). Live smoke tests
above used `RUN_LIVE` creds in `.env.local` and hit OpenAI GPT-4o + Whisper.

## Known blockers

None. Track is done.

## Recommended next pickup

- **VER-1** (INTEL-4 now merged, so VER can wire `verify_edit` into the
  `edit_region` / `restyle` completion hooks and set retry policy).
- **DET-6** `transcribe` + `add_captions` — `transcribe` cache is live.
- **KARD-2** shot selection — shots persisted on `shot_metadata_json`.
