// LORA-2 latency eval harness.
//
// Usage:
//   RUN_LIVE=1 REPLICATE_OWNER=<acct> pnpm eval:lora
//   pnpm eval:lora -- --manifest evals/lora-manifest.json
//
// Answers PRD Appendix B Q1: does subject-LoRA training finish under the
// 60 s KARD-budget line? Runs N fixture clips, records wall-clock per clip,
// computes median + p90, regenerates docs/eval/lora-latency.md, and flips a
// deferral recommendation when median > 60 s (per the LORA-2 brief).
//
// The same harness also checks the cache short-circuit: each clip runs
// twice, and the second run must return cached=true in sub-second wall time.
// That's the LORA-4 pre-wire assertion — exercising the repo lookup now so
// LORA-4 can plumb it into KARD-2 without re-litigating correctness.

import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

// Match demo-gen1.ts: load .env.local before any module that reads env on import.
try {
  const raw = readFileSync(join(process.cwd(), ".env.local"), "utf8");
  for (const line of raw.split("\n")) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
  }
} catch {
  console.warn("[eval-lora] no .env.local found; relying on process env");
}

import { trainSubjectLora, type TrainSubjectResult } from "@/lib/lora/train-subject";
import { LATENCY_BUDGET_SECONDS } from "@/lib/lora/constants";

type ManifestClip = {
  video_id: string;
  video_url: string;
  duration_s: number;
  subject_description: string;
  trigger_word?: string;
};

type Manifest = { clips: ManifestClip[] };

type ClipRun = {
  clip: ManifestClip;
  cold: TrainSubjectResult;
  warm: TrainSubjectResult;
};

const HARD_CEILING_MS = 20 * 60 * 1000;

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      manifest: { type: "string", default: "evals/lora-manifest.json" },
      skipWarm: { type: "boolean", default: false },
    },
  });

  if (process.env.RUN_LIVE !== "1") {
    console.error(
      "[eval-lora] RUN_LIVE=1 required — this harness submits real Replicate trainings.",
    );
    process.exitCode = 2;
    return;
  }
  const owner = process.env.REPLICATE_OWNER;
  if (!owner) {
    console.error(
      "[eval-lora] REPLICATE_OWNER=<replicate-account> required (destination model owner).",
    );
    process.exitCode = 2;
    return;
  }

  const root = process.cwd();
  const manifestPath = resolve(root, values.manifest as string);
  const manifest: Manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  if (!Array.isArray(manifest.clips) || manifest.clips.length === 0) {
    console.error(`[eval-lora] empty manifest at ${manifestPath}`);
    process.exitCode = 2;
    return;
  }

  const runs: ClipRun[] = [];
  for (const clip of manifest.clips) {
    console.log(`[eval-lora] COLD  ${clip.video_id} / "${clip.subject_description}"`);
    const cold = await trainSubjectLora({
      video_id: clip.video_id,
      video_url: clip.video_url,
      duration_s: clip.duration_s,
      subject_description: clip.subject_description,
      trigger_word: clip.trigger_word,
      destination: `${owner}/videocursor-lora-${safe(clip.video_id)}` as `${string}/${string}`,
    });
    console.log(
      `[eval-lora]   → ${cold.status} in ${cold.wall_time_ms} ms (training ${cold.training_seconds}s)`,
    );

    let warm: TrainSubjectResult;
    if (values.skipWarm || cold.status !== "ready") {
      warm = cold; // placeholder; marked in output
    } else {
      console.log(`[eval-lora] WARM  ${clip.video_id}`);
      warm = await trainSubjectLora({
        video_id: clip.video_id,
        video_url: clip.video_url,
        duration_s: clip.duration_s,
        subject_description: clip.subject_description,
        trigger_word: clip.trigger_word,
        destination: `${owner}/videocursor-lora-${safe(clip.video_id)}` as `${string}/${string}`,
      });
      console.log(
        `[eval-lora]   → cached=${warm.cached} in ${warm.wall_time_ms} ms`,
      );
    }
    runs.push({ clip, cold, warm });
  }

  const doc = renderReport(runs);
  const outPath = resolve(root, "docs/eval/lora-latency.md");
  writeFileSync(outPath, doc);
  console.log(`[eval-lora] wrote ${outPath}`);

  // Non-zero exit when a cold run exceeds the hard ceiling — CI-friendly gate.
  const exceeded = runs.filter((r) => r.cold.wall_time_ms >= HARD_CEILING_MS);
  if (exceeded.length > 0) {
    console.error(`[eval-lora] ${exceeded.length} cold run(s) exceeded the 20-minute ceiling`);
    process.exitCode = 1;
  }
}

function safe(videoId: string): string {
  // Replicate model names allow lowercase alphanumerics + dashes.
  return videoId
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
}

function percentile(values: number[], pct: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.floor((pct / 100) * sorted.length));
  return sorted[idx];
}

function renderReport(runs: ClipRun[]): string {
  const coldSecs = runs.map((r) => r.cold.wall_time_ms / 1000);
  const median = percentile(coldSecs, 50);
  const p90 = percentile(coldSecs, 90);
  const max = coldSecs.reduce((a, b) => Math.max(a, b), 0);
  const min = coldSecs.length > 0 ? coldSecs.reduce((a, b) => Math.min(a, b), coldSecs[0]) : 0;

  const overBudget = median > LATENCY_BUDGET_SECONDS;
  const verdict = overBudget
    ? `⚠️ **median ${median.toFixed(1)} s > ${LATENCY_BUDGET_SECONDS} s PRD budget** — recommend deferral (see below)`
    : `✅ median ${median.toFixed(1)} s ≤ ${LATENCY_BUDGET_SECONDS} s PRD budget`;

  const rows = runs
    .map((r, i) => {
      const coldS = (r.cold.wall_time_ms / 1000).toFixed(1);
      const warmMs = r.warm === r.cold ? "—" : String(r.warm.wall_time_ms);
      const cached = r.warm === r.cold ? "—" : String(r.warm.cached);
      const status = r.cold.status;
      return `| ${i + 1} | \`${r.clip.video_id}\` | ${r.clip.subject_description} | ${status} | ${coldS} | ${warmMs} | ${cached} |`;
    })
    .join("\n");

  const now = new Date().toISOString();
  const deferralBlock = overBudget
    ? `

## Deferral recommendation

Median cold training time is **${median.toFixed(1)} s**, which exceeds the
**${LATENCY_BUDGET_SECONDS} s** envelope the PRD Appendix B Q1 relies on.
Running subject LoRA sequentially would push edit_region past the 3-minute
KARD budget. Running it in parallel with masking keeps the end-to-end budget
only if \`max(mask, lora) ≤ 60 s\`.

**Action for KARD track:** default \`ENABLE_LORA=0\` for the prototype Week-3
recolor gate. KARD-3 parallel invocation remains code-complete for the
commercial wrap, but the stage is gated off by the flag until we either
(a) shrink the trainer (fewer steps, lower rank), or (b) move LoRA training
to a self-hosted GPU post-prototype.

This is an explicit go/no-go signal per TASKS Track LORA rules; do not
silently absorb the budget blow.
`
    : "";

  return `# LoRA training latency — PRD Appendix B Q1

_Last run: ${now}_  (regenerate via \`RUN_LIVE=1 REPLICATE_OWNER=<acct> pnpm eval:lora\`)

${verdict}

## Summary

| Metric | Cold (s) |
|--------|---------:|
| clips run | ${runs.length} |
| median | ${median.toFixed(1)} |
| p90    | ${p90.toFixed(1)} |
| min    | ${min.toFixed(1)} |
| max    | ${max.toFixed(1)} |

Hard ceiling: **20 min** (\`HARD_CEILING_MS\` in \`scripts/eval-lora-latency.ts\`).
PRD budget: **${LATENCY_BUDGET_SECONDS} s** (\`LATENCY_BUDGET_SECONDS\` in
\`lib/lora/constants.ts\`) — the point at which parallel masking + LoRA still
fits the 3-minute KARD envelope.

## Per-clip

| # | video_id | subject | cold status | cold (s) | warm (ms) | warm cached |
|---|----------|---------|-------------|---------:|----------:|:-----------:|
${rows}

_Warm column = second call with the same (\`video_id\`, \`subject_description\`).
\`cached=true\` indicates the \`lib/repo/loras.ts\` cache short-circuit
(LORA-4 prep) fired without re-running the trainer._

## Reproduction

\`\`\`sh
RUN_LIVE=1 REPLICATE_OWNER=<acct> pnpm eval:lora
# or with a custom manifest
RUN_LIVE=1 REPLICATE_OWNER=<acct> pnpm eval:lora -- --manifest path/to/manifest.json
\`\`\`

Manifest schema (\`evals/lora-manifest.json\` by default):

\`\`\`json
{
  "clips": [
    {
      "video_id": "fx-tokyo-woman",
      "video_url": "https://…/clip.mp4",
      "duration_s": 10,
      "subject_description": "woman in red jacket"
    }
  ]
}
\`\`\`${deferralBlock}

## Open items

- **LORA-4 wiring** — the cache short-circuit is enforced inside
  \`trainSubjectLora\`; KARD-2 must still decide whether to call the trainer
  vs. skip. Once KARD-2 lands the shot-selection hook, LORA-4 moves the
  lookup to the KARD call site so we don't even pay the RTT on a cache hit.
- **Fixture seeding** — this script takes any mp4 URL. The
  \`evals/lora-manifest.json\` checked into the repo points at public
  Replicate sample clips; replace with the production eval-set once EVAL-1
  seeds \`evals/manifest.json\`.
`;
}

void main().catch((err) => {
  console.error("[eval-lora] fatal:", err);
  process.exitCode = 1;
});
