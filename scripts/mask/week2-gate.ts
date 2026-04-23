// Week-2 gate runner for MASK-4.
//
// For each clip in the manifest, runs the full mask_object pipeline through
// dispatchTool (so we exercise the real job-lifecycle), but swaps the
// upload / sign / createMaskRow / videosRepo deps with in-memory fakes so we
// don't need Supabase to be live. Florence-2, SAM2, RVM calls are LIVE.
//
// Pass: >=8/10 non-empty mask (pipeline succeeded + matte bytes >= threshold).
//
// Usage:
//   RUN_LIVE=1 pnpm tsx scripts/mask/week2-gate.ts
//   RUN_LIVE=1 pnpm tsx scripts/mask/week2-gate.ts --manifest scripts/mask/week2-gate.manifest.json
//
// Output: writes results to docs/mask/week2-gate.md and prints a summary.

import { readFileSync } from "node:fs";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

// Hand-roll .env.local load — matches scripts/smoke-clients.ts pattern so
// tsx runs don't need a Next dev server sidecar.
try {
  const raw = readFileSync(join(process.cwd(), ".env.local"), "utf8");
  for (const line of raw.split("\n")) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
  }
} catch {
  console.warn("No .env.local found — relying on process env.");
}

import { BUCKETS } from "@/lib/clients/supabase";
import { replicate } from "@/lib/clients/replicate";
import type { VideoRow, VideosRepo } from "@/lib/repo/videos";

// ---- Rate-limit aware .run() wrapper ---------------------------------------
// While account credit < $5, Replicate caps us at 6 req/min with burst=1.
// A single mask_object pipeline makes 4 Replicate calls back-to-back
// (frame extract → Florence-2 → SAM2 → RVM), so without pacing we trip 429
// on call #2 every time. Patch the SDK client to retry with the server-hinted
// `retry_after` on 429s. Also enforce a floor between requests so we stay
// under the limit even across clips.

const MIN_SPACING_MS = 11_000; // 6 req/min ≈ 10s; 11s floor for safety.
let lastCallAt = 0;

function patchReplicateForRateLimits(): void {
  const client = replicate();
  const original = client.run.bind(client) as (
    ref: string,
    opts: unknown,
  ) => Promise<unknown>;
  (client as unknown as { run: typeof original }).run = async (
    ref: string,
    opts: unknown,
  ) => {
    for (let attempt = 0; attempt < 5; attempt++) {
      const wait = Math.max(0, lastCallAt + MIN_SPACING_MS - Date.now());
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      lastCallAt = Date.now();
      try {
        return await original(ref, opts);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const m = /status 429.*retry_after["']?:\s*(\d+)/i.exec(msg);
        if (!m) throw err;
        const backoff = Math.max(
          (Number.parseInt(m[1], 10) + 2) * 1000,
          MIN_SPACING_MS,
        );
        console.warn(`  ↺ 429 on ${ref.split(":")[0]} — sleeping ${backoff}ms`);
        await new Promise((r) => setTimeout(r, backoff));
      }
    }
    throw new Error(`replicate 429 — exhausted retries for ${ref}`);
  };
}
import type { MaskRow } from "@/lib/repo/masks";
import {
  clearHandlers,
  dispatchTool,
  registerHandler,
  setJobsRepo,
  type DispatchContext,
} from "@/lib/tools/dispatch";
import { InMemoryJobsRepo } from "@/lib/tools/jobs-repo";
import { makeMaskObjectHandler } from "@/lib/tools/handlers/mask-object";
import type { LongJobMessage } from "@/lib/tools/types";

type Clip = {
  id: string;
  video_url: string;
  object_description: string;
  label?: string;
};

type Manifest = {
  notes?: string[];
  clips: Clip[];
};

type ClipResult = {
  id: string;
  label?: string;
  object_description: string;
  ok: boolean;
  pass: boolean; // pass = ok && matte >= MIN_MATTE_BYTES
  quality_score?: number;
  florence_confidence?: number;
  matte_bytes?: number;
  stages: string[];
  error?: string;
  elapsed_ms: number;
};

const MIN_MATTE_BYTES_FOR_GATE = 4_000;

async function main(): Promise<void> {
  if (process.env.RUN_LIVE !== "1") {
    console.error(
      "Refusing to run the Week-2 gate without RUN_LIVE=1 — this spends on Replicate.",
    );
    process.exit(2);
  }

  const manifestPath = argValue("--manifest") ??
    resolve(process.cwd(), "scripts/mask/week2-gate.manifest.json");
  const outPath = argValue("--out") ??
    resolve(process.cwd(), "docs/mask/week2-gate.md");

  const manifest = JSON.parse(
    await readFile(manifestPath, "utf8"),
  ) as Manifest;
  console.log(`Loaded ${manifest.clips.length} clips from ${manifestPath}`);

  patchReplicateForRateLimits();

  const results: ClipResult[] = [];
  for (const clip of manifest.clips) {
    const r = await runClip(clip);
    results.push(r);
    const tag = r.pass ? "PASS" : r.ok ? "OK(thin)" : "FAIL";
    console.log(
      `[${tag}] ${clip.id} conf=${fmt(r.florence_confidence)} score=${fmt(r.quality_score)} bytes=${r.matte_bytes ?? "?"} ms=${r.elapsed_ms}${r.error ? "  err=" + r.error : ""}`,
    );
  }

  const passed = results.filter((r) => r.pass).length;
  const total = results.length;
  const verdict = passed >= 8 ? "✅ PASS" : "❌ FAIL";
  console.log(`\n${verdict}  ${passed}/${total} non-empty mask`);

  await mkdir(dirname(outPath), { recursive: true });
  const manifestDisplayPath = manifestPath.startsWith(process.cwd())
    ? manifestPath.slice(process.cwd().length + 1)
    : manifestPath;
  await writeFile(
    outPath,
    renderReport({ results, passed, total, verdict, manifestPath: manifestDisplayPath }),
  );
  console.log(`Wrote ${outPath}`);
  process.exit(passed >= 8 ? 0 : 1);
}

async function runClip(clip: Clip): Promise<ClipResult> {
  const videoRow: VideoRow = {
    id: `gate-${clip.id}`,
    project_id: "gate-project",
    source_type: "upload",
    parent_id: null,
    prompt: null,
    video_url: clip.video_url,
    thumb_url: null,
    storage_key: null,
    duration_s: null,
    aspect_ratio: null,
    shot_metadata_json: {},
    subject_lora_url: null,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  } as unknown as VideoRow;

  const videosRepo: VideosRepo = {
    async getById() {
      return videoRow;
    },
    async getPlaybackUrl() {
      return clip.video_url;
    },
    readShotMetadataCache() {
      return undefined;
    },
    async writeShotMetadataCache() {},
    async setShots() {},
  };

  let capturedBytes = 0;
  const fakeUpload = async (path: string, body: Uint8Array, contentType: string) => {
    capturedBytes = body.byteLength;
    return {
      bucket: BUCKETS.masks,
      path,
      fullPath: `${BUCKETS.masks}/${path}`,
      supabaseUri: `supabase://${BUCKETS.masks}/${path}`,
      storageKey: `${BUCKETS.masks}/${path}`,
      _contentType: contentType,
    };
  };
  const fakeSign = async (p: string) => `memory://signed/${p}`;
  const fakeCreateMaskRow = async (input: {
    video_id: string;
    object_description: string;
    prompt_hash: string;
    quality_score?: number | null;
  }): Promise<MaskRow> =>
    ({
      id: `gate-mask-${clip.id}`,
      video_id: input.video_id,
      object_description: input.object_description,
      prompt_hash: input.prompt_hash,
      source: "text",
      sam2_output_url: null,
      quality_score: input.quality_score ?? null,
      coverage_frames: null,
      created_at: new Date().toISOString(),
    }) as unknown as MaskRow;

  const handler = makeMaskObjectHandler({
    videosRepo,
    upload: fakeUpload,
    sign: fakeSign,
    createMaskRow: fakeCreateMaskRow,
  });

  const repo = new InMemoryJobsRepo();
  setJobsRepo(repo);
  clearHandlers();
  registerHandler("mask_object", { class: "intelligence", run: handler });

  const events: LongJobMessage[] = [];
  const ctx: DispatchContext = {
    project_id: "gate-project",
    video_id: videoRow.id,
    request_id: `gate-${clip.id}`,
    onEvent: (e) => events.push(e),
  };

  const started = Date.now();
  const res = await dispatchTool(
    "mask_object",
    {
      video_id: videoRow.id,
      object_description: clip.object_description,
    },
    ctx,
  );
  const elapsed_ms = Date.now() - started;

  const completed = events.find((e) => e.event === "completed");
  const stages = events.filter((e) => e.event === "stage").map((e) => e.stage ?? "?");
  const quality_score =
    (completed?.payload?.quality_score as number | undefined) ??
    (res.result as { quality_score?: number } | undefined)?.quality_score;
  const florence_confidence =
    (completed?.payload?.florence_confidence as number | undefined) ??
    (res.result as { florence_confidence?: number } | undefined)?.florence_confidence;

  const pass = res.ok && capturedBytes >= MIN_MATTE_BYTES_FOR_GATE;

  return {
    id: clip.id,
    label: clip.label,
    object_description: clip.object_description,
    ok: res.ok,
    pass,
    quality_score,
    florence_confidence,
    matte_bytes: capturedBytes || undefined,
    stages,
    error: res.error,
    elapsed_ms,
  };
}

function argValue(flag: string): string | undefined {
  const i = process.argv.indexOf(flag);
  if (i === -1) return undefined;
  return process.argv[i + 1];
}

function fmt(n: number | undefined): string {
  if (n === undefined) return "—";
  return n.toFixed(2);
}

function renderReport(args: {
  results: ClipResult[];
  passed: number;
  total: number;
  verdict: string;
  manifestPath: string;
}): string {
  const { results, passed, total, verdict, manifestPath } = args;
  const date = new Date().toISOString().slice(0, 10);

  const rows = results
    .map((r, i) => {
      const num = String(i + 1).padStart(2, "0");
      return `| ${num} | \`${r.id}\` | \`${r.object_description}\` | ${r.pass ? "✅" : "❌"} | ${fmt(r.florence_confidence)} | ${fmt(r.quality_score)} | ${r.matte_bytes ?? "—"} | ${r.elapsed_ms} ms | ${r.error ?? ""} |`;
    })
    .join("\n");

  return `# Week-2 gate — \`mask_object\`

Run date: ${date}

Pass criterion (per boss instruction): **≥8/10 clips produce a non-empty mask**
(pipeline succeeds end-to-end AND the RVM matte exceeds
${MIN_MATTE_BYTES_FOR_GATE} bytes on download).

Manifest: \`${manifestPath}\`

## Verdict

${verdict} — ${passed}/${total} non-empty mask.

## Results

| # | clip | prompt | pass | florence_confidence | quality_score | matte_bytes | elapsed | error |
|---|------|--------|------|--------------------|---------------|-------------|---------|-------|
${rows}

## Pipeline

Every clip runs:

1. \`masking\` — Florence-2 \`Caption to Phrase Grounding\` on the anchor frame at t=0.
2. \`propagating\` — SAM2 (\`meta/sam-2-video\`) clicks the bbox centre,
   \`mask_type=binary\`, \`output_video=true\`.
3. \`compositing\` — RVM (\`arielreplicate/robust_video_matting\`) runs on the
   source video with \`output_type=alpha-mask\`.
4. \`downloading\` — matte → in-memory upload (Supabase \`masks\` bucket in
   production; this harness fakes the upload so the gate does not depend on
   Supabase availability).
5. \`verifying\` — \`quality_score\` computed + \`masks\` row (faked here).

## Known caveats

- Florence-2 \`confidence\` is a coverage proxy, not a real score: 1 if the
  grounding returned exactly one bbox, 0.7 on multiples, 0 on miss.
- RVM on Replicate is end-to-end on the source video — it does **not** consume
  the SAM2 mask. The returned \`mask_url\` is therefore an RVM-refined alpha
  matte for the visually salient foreground, not a text-constrained selection.
  SAM2's binary selection is recorded in \`sam2_selection_url\` for KARD-6
  fusion.
- Failures with \`object_not_found\` indicate Florence-2 could not ground the
  prompt on the anchor frame. Swap the prompt or use MASK-5's point-prompt
  correction endpoint.

## Reproduction

\`\`\`bash
RUN_LIVE=1 pnpm tsx scripts/mask/week2-gate.ts
# or override the manifest:
RUN_LIVE=1 pnpm tsx scripts/mask/week2-gate.ts --manifest scripts/mask/week2-gate.manifest.json
\`\`\`
`;
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
