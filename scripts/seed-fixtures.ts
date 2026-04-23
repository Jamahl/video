// DB-6 — seed the demo dataset.
//
// Uploads every clip in lib/fixtures/sample-assets.ts to the `fixtures`
// Supabase bucket, then inserts a demo project + videos row per clip so FE
// and ORC can dogfood the full pipeline without burning Replicate/OpenAI
// budget. Idempotent: re-running upserts (fixtures bucket) and no-ops on
// projects/videos that already exist (keyed by stable demo ids).
//
// Usage:
//   pnpm seed:fixtures                   # live — uploads + inserts
//   pnpm seed:fixtures -- --dry-run      # prints the plan, no network
//
// Live mode needs NEXT_PUBLIC_SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY.

import { readFileSync, existsSync } from "node:fs";
import { basename, join } from "node:path";
import { parseArgs } from "node:util";

// Hand-rolled .env.local loader (matches scripts/smoke-clients.ts + demo-gen1.ts).
try {
  const raw = readFileSync(join(process.cwd(), ".env.local"), "utf8");
  for (const line of raw.split("\n")) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
  }
} catch {
  console.warn("[seed] No .env.local found — relying on process env.");
}

import { BUCKETS } from "@/lib/clients/supabase";
import { SAMPLE_ASSETS, type SampleAsset } from "@/lib/fixtures/sample-assets";

// Stable demo project id — re-running seed must resolve to the same row.
export const DEMO_PROJECT_ID = "00000000-0000-0000-0000-0000000f1xde";
export const DEMO_PROJECT_NAME = "Demo Fixtures";

// Where this script looks for the source bytes of each SampleAsset. We try
// a few sensible locations before giving up.
export function resolveLocalSource(asset: SampleAsset, cwd = process.cwd()): string | null {
  const candidates = [
    join(cwd, "fixtures", asset.object_path),
    join(cwd, "fixtures", basename(asset.object_path)),
    // Fallback: reuse the intel-describe 4KB SMPTE bars clip as a placeholder
    // so a fresh checkout without real fixtures can still seed DB rows and
    // storage objects end-to-end without carrying heavy binaries in git.
    join(cwd, "fixtures", "intel-describe", "01_smpte_bars.mp4"),
  ];
  for (const p of candidates) if (existsSync(p)) return p;
  return null;
}

type SeedPlan = {
  project: { id: string; name: string };
  uploads: Array<{
    asset: SampleAsset;
    localPath: string | null;
    storageKey: string;
    supabaseUri: string;
  }>;
};

export function buildPlan(assets: SampleAsset[] = SAMPLE_ASSETS): SeedPlan {
  return {
    project: { id: DEMO_PROJECT_ID, name: DEMO_PROJECT_NAME },
    uploads: assets.map((asset) => {
      const bucket = BUCKETS[asset.bucket];
      return {
        asset,
        localPath: resolveLocalSource(asset),
        storageKey: `${bucket}/${asset.object_path}`,
        supabaseUri: `supabase://${bucket}/${asset.object_path}`,
      };
    }),
  };
}

function printPlan(plan: SeedPlan): void {
  console.log(`[seed] project: ${plan.project.id} "${plan.project.name}"`);
  for (const u of plan.uploads) {
    const src = u.localPath ?? "(no local source — would be skipped)";
    console.log(`[seed] ${u.asset.id}`);
    console.log(`         src : ${src}`);
    console.log(`         dst : ${u.supabaseUri}`);
    console.log(`         key : ${u.storageKey}`);
  }
}

async function runLive(plan: SeedPlan): Promise<void> {
  // Dynamic imports so --dry-run never touches server-only modules.
  const { supabaseServer, BUCKETS: B } = await import("@/lib/clients/supabase");
  const { uploadObject } = await import("@/lib/storage");
  const { createProject, getProject } = await import("@/lib/repo/projects");
  const { createVideo } = await import("@/lib/repo/videos");

  const sb = supabaseServer();

  // 1) Project — upsert via explicit id.
  const existing = await getProject(plan.project.id);
  if (!existing) {
    const { error } = await sb
      .from("projects")
      .insert({ id: plan.project.id, name: plan.project.name });
    if (error) throw new Error(`insert demo project failed: ${error.message}`);
    console.log(`[seed] project created ${plan.project.id}`);
  } else {
    console.log(`[seed] project exists  ${plan.project.id} (no-op)`);
  }

  // Index existing videos on this project so we skip reinserts.
  const { data: existingVideos, error: listErr } = await sb
    .from("videos")
    .select("id, storage_key")
    .eq("project_id", plan.project.id);
  if (listErr) throw new Error(`list existing videos failed: ${listErr.message}`);
  const seenKeys = new Set(
    (existingVideos ?? [])
      .map((r) => r.storage_key)
      .filter((k): k is string => typeof k === "string"),
  );

  // 2 + 3) Uploads + video rows.
  for (const u of plan.uploads) {
    if (!u.localPath) {
      console.warn(`[seed] skip ${u.asset.id} — no local source`);
      continue;
    }
    const bytes = readFileSync(u.localPath);
    const res = await uploadObject(B.fixtures, u.asset.object_path, bytes, {
      contentType: "video/mp4",
      upsert: true,
    });
    console.log(`[seed] upload ok ${res.storageKey}`);

    if (seenKeys.has(res.storageKey)) {
      console.log(`[seed] video row exists for ${res.storageKey} (no-op)`);
      continue;
    }
    const video = await createVideo({
      project_id: plan.project.id,
      source_type: "upload",
      storage_key: res.storageKey,
      prompt: u.asset.label,
      duration_s: u.asset.duration_s,
      aspect_ratio: u.asset.aspect_ratio,
    });
    console.log(`[seed] video row ${video.id} -> ${res.storageKey}`);
    // createProject is unused in the existing-row branch; see CreateProjectInput
    // if the boss wants us to move that fallback path onto it.
    void createProject;
  }
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      "dry-run": { type: "boolean", default: false },
    },
    allowPositionals: false,
  });
  const plan = buildPlan();
  printPlan(plan);

  if (values["dry-run"]) {
    console.log("[seed] --dry-run set, exiting without network calls.");
    return;
  }
  await runLive(plan);
  console.log("[seed] done.");
}

// Only run when invoked directly (not when imported by tests).
const entry = process.argv[1] ?? "";
if (entry.endsWith("seed-fixtures.ts") || entry.endsWith("seed-fixtures.js")) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
