# Week-3 recolor gate

> **Status:** not yet run.
>
> This file is a template. Running the gate overwrites it with the live
> verdict + per-clip table. Until then, the numbers below are placeholders.

## Verdict

⏳ **PENDING** — run `RUN_LIVE=1 pnpm gates:week3-recolor` to populate.

| Metric | Measured | Target | Pass |
|---|---|---|---|
| first-attempt pass rate | — | ≥ 78.0% | — |
| post-retry pass rate | — | ≥ 92.0% | — |
| total clips | — | ≥ 50 | — |

Pass criterion (PRD §11): first-attempt ≥ 78% AND post-retry ≥ 92%. Both
must be green to proceed to Week 4 (EVAL-6).

## Inputs

- Manifest: `fixtures/eval/recolor.json` (EVAL-1, 30 clips at ship — short of
  the PRD 50-clip floor; extend before treating a run as authoritative).
- Tool: `edit_region` (KARD-7, recolor mode).
- Clip count: 50 required (PRD §11).
- Verify threshold: `verify_score ≥ 4` (PRD §E.3.3 GPT judge).

## How the gate fires

```bash
# Real run — spends Replicate credits (~$50-100 at prototype scale).
RUN_LIVE=1 pnpm gates:week3-recolor

# Smoke the plumbing without hitting Replicate:
pnpm gates:week3-recolor --dry
```

The script:

1. Loads `fixtures/eval/recolor.json` via `lib/eval/runner#loadManifestForClass`.
2. Runs every clip through `runEditRegion` (KARD-7).
3. Writes the raw CSV to `docs/eval/edit_region-recolor-<ts>.csv`.
4. Rolls up first-attempt / post-retry rates via `lib/eval/dashboard#rollup`.
5. Compares to the PRD thresholds. Exits 0 on GO, 1 on NO-GO.
6. Overwrites this file with the live verdict + per-clip table.

## Pre-run checklist

- [ ] `fixtures/eval/recolor.json` has ≥ 50 clips (currently 30 — extend first).
- [ ] Every `source_video_id` in the manifest resolves in the `videos` table.
- [ ] Replicate account has ≥ $100 credit to avoid the 6-req/min throttle.
- [ ] `verify_edit` (INTEL-4) is green on the dev set.
- [ ] KARD-7 green on spot checks for recolor mode.

## Next steps

- **Green:** proceed to EVAL-6 (Week-4 all-modes gate).
- **Red:** triage failures in the `## Failures` block the script writes.
  Iterate KARD-7, re-run. No Week 4 work until this gate flips.
