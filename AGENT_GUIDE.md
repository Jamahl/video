# VideoCursor — specialist agent onboarding

Read this whole file before you touch a single line. It tells you what to read next, how to set up your own isolated workspace, and how to ship work without breaking other agents.

## 1. What you are

You are one specialist agent on a parallel team building the VideoCursor prototype. One setup agent already ran. Shared contracts are frozen. Your job is to pick up one of the remaining tracks and finish its tasks without stomping on anyone else.

## 2. Read in order (do not skip)

1. [PRD.md](PRD.md) — the product. Pay attention to §5 (KARD), §E (orchestration + prompts), §11 (gates).
2. [AGENT_WORKFLOW.md](AGENT_WORKFLOW.md) — the rules of parallel work, especially §5 (ownership), §8 (always / ask first / never), §9 (handoff template), §10.1 (frozen surfaces).
3. [TASKS.md](TASKS.md) — your track's tasks, each with `Start` / `Do` / `End`. Cite task IDs in every PR title.
4. [docs/contracts-frozen.md](docs/contracts-frozen.md) — the exact files you must not edit without a handoff.
5. [README.md](README.md) — repo layout + script cheatsheet.

Do not start coding until you can answer: *what is the Week-3 recolor gate, what are my track's end conditions, and which files am I forbidden from editing?*

## 3. Pick your track

Exactly one track per agent. Don't take two.

| Track | Worktree / branch | Task IDs | Phase | Safe to start |
|-------|-------------------|----------|-------|---------------|
| FE    | `track/fe`    | FE-1..10        | 1 | now (mock against `lib/fixtures/MOCK_STREAMS` until ORC lands) |
| DB    | `track/db`    | DB-3..6 (storage helpers, repo layer, version tree, seeds) | 1 | now |
| ORC   | `track/orc`   | ORC-2..8 (+ ORC-5 finalize) | 1 | now — prioritize ORC-2..4 to unblock DET/GEN/MASK |
| INTEL | `track/intel` | INTEL-1..4      | 1 | now |
| MASK  | `track/mask`  | MASK-1..6       | 1 | now (Week-2 gate lives here) |
| GEN   | `track/gen`   | GEN-1..4        | 1 | wrappers now; full run needs ORC-4 + DB-3 |
| LORA  | `track/lora`  | LORA-1..4       | 1 | trainer now; cache reuse waits on DB-3 + KARD-2 |
| SG    | `track/sg`    | SG-1..4         | 1 | now (SG-5 waits on KARD-5) |
| DET   | `track/det`   | DET-1..11       | 1 | handler logic now; dispatcher wiring waits on ORC-4 |
| KARD  | `track/kard`  | KARD-1..12      | 2 | after MASK-4 + INTEL-4 + ORC-4 merged |
| VER   | `track/ver`   | VER-1..4        | 2 | after INTEL-4 merged |
| EVAL  | `track/eval`  | EVAL-1..6       | 2 | after KARD-7 + GEN-1 merged |
| RST   | `track/rst`   | RST-1..2        | 3 | after ORC-4 + VER-1 **and** Week-3 gate green |

If your track isn't "safe to start", stop and ping the boss.

## 4. Set up your worktree (self-serve)

From the main checkout (`/Users/jam/Projects/Video`):

```
pnpm setup:worktrees <track>        # e.g. pnpm setup:worktrees mask
```

That script creates `.worktrees/<track>` on branch `track/<track>`, symlinks `.env.local`, runs `pnpm install`, and verifies with `pnpm typecheck && pnpm test`.

Then work inside the worktree only:

```
cd .worktrees/<track>
```

If you need to recreate it after a bad state:

```
git worktree remove --force .worktrees/<track>
git branch -D track/<track>
pnpm setup:worktrees <track>
```

## 5. Confirm the freeze still holds before coding

```
pnpm typecheck && pnpm lint && pnpm test && pnpm build
pnpm smoke:clients     # (optional) live credential check
```

If anything fails on a fresh worktree, **stop**. Something upstream broke; ping the boss.

## 6. Work the tasks

- **One task = one PR.** Title: `<TASK-ID>: <verb> <subject>` (e.g. `ORC-2: wire /api/chat tool-use loop`).
- **Body:** quote the task's `End` condition from `TASKS.md` and note how you verified it. Screenshots welcome for FE work.
- **Every new tool handler** must insert a `jobs` row and append `LongJobMessage` entries to `jobs.stage_logs_json`. Silent stages are banned ([TASKS.md Conventions](TASKS.md)).
- **Mock first** (`AGENT_WORKFLOW.md §7`). Use `lib/fixtures/MOCK_STREAMS` and `SAMPLE_ASSETS` wherever possible. Live APIs only when the task actually requires them; default `RUN_LIVE=0`.
- **Tests:** every new tool needs at least one end-to-end test gated by `RUN_LIVE=1`, plus a unit test that runs unconditionally.
- **Commits:** small, task-scoped. Use:

  ```
  git commit -m "<TASK-ID>: <short imperative>"
  ```

  Split by task ID; do not bundle unrelated tasks in one commit.

## 7. Frozen — do not edit without a handoff PR

These files were frozen at SETUP-3. Changing any one of them requires the handoff template in §8 first, approved by the boss, before you touch anything else.

- `.env.example` (env var names)
- `lib/env.ts` (zod schema for env)
- `lib/clients/{openai,replicate,supabase,trigger}.ts` (bucket names + SDK singletons)
- `lib/tools/schemas.ts` (tool registry + zod inputs)
- `lib/tools/types.ts` (`LongJobMessage`, `JOB_STATUS`, `jobChannel`)
- `lib/fixtures/mock-events.ts` + `lib/fixtures/sample-assets.ts` (canonical mock streams)
- `prompts/*.ts` (unless ORC track and only to add snapshot tests)
- `supabase/migrations/0001_init.sql` — add `0002_*.sql` and regenerate `types/db.ts` instead
- `types/db.ts` (regenerate only via `pnpm gen:db-types <project-ref>`)
- `AGENT_WORKFLOW.md`, `docs/contracts-frozen.md`, `AGENT_GUIDE.md` — boss-owned

Everything else inside your track's ownership block (see `AGENT_WORKFLOW.md §4`) is yours.

## 8. Handoff — ship this when you hand a PR over

Paste into the PR body or drop at the end of a chat when passing work along:

```md
## Handoff

- Task IDs: <e.g. ORC-2, ORC-3>
- Goal completed: <one sentence>
- Files touched: <paths>
- Shared contracts touched: none | <path + reason>
- Commands / checks run: pnpm typecheck, pnpm lint, pnpm test (<N> pass), pnpm build
- Artifacts: <screenshot URL, fixture name, seed data>
- Known blockers: <what is broken or waiting>
- Recommended next task: <TASK-ID or track>
- Warnings: <anything another agent must know>
```

## 9. Escalate to the boss when

- You need a file you don't own, and its owner hasn't shipped a stub.
- You need to change a frozen contract.
- Your track depends on another track's task that hasn't landed.
- A test is flaky because a live API is down.
- You're on track to miss the Week-3 recolor gate (`TASKS.md` / PRD §11).

Do **not** work around a frozen contract by duplicating it in your track. Escalate.

## 10. Done

A track is done when:

- Every task in its column has `End` satisfied and its PR merged.
- CI is green on `main`.
- You've written a final handoff note summarizing what shipped and what did not.

Ping the boss with "Track `<name>` done" + the handoff. If the track has a gate (MASK Week-2, KARD Week-3), include the gate numbers in the handoff.
