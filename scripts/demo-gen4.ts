// GEN-4 smoke — Wan 2.2 i2v reference-image conditioning.
//
// Usage: RUN_LIVE=1 pnpm demo:gen4
//
// Runs three distinct reference images through `generate_video
// model='wan-2.2'` with a matching prompt. For each:
//   - asserts the handler returns a non-empty signed `video_url`
//   - asserts `duration_s > 0` on the result payload
//   - asserts HEAD <video_url> returns 200
//
// Not an eval — the visible conditioning check is still human-in-the-loop
// (inspect the three URLs printed at the end). This script just proves the
// i2v routing + pin + signed-URL round-trip work end-to-end on real input.
//
// Reference images default to stable picsum.photos ids so the smoke can run
// anywhere without uploading fixtures first. Override with --images url1,url2,url3.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";

try {
  const raw = readFileSync(join(process.cwd(), ".env.local"), "utf8");
  for (const line of raw.split("\n")) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
  }
} catch {
  console.warn("[gen4] No .env.local found — relying on process env.");
}

import { supabaseServer } from "@/lib/clients/supabase";
import { generateVideoHandler } from "@/lib/tools/handlers/generate-video";
import type { GenerateVideoOutput } from "@/lib/tools/handlers/generate-video";
import type { HandlerContext } from "@/lib/tools/dispatch";

type Case = { label: string; image_url: string; prompt: string };

const DEFAULT_CASES: Case[] = [
  {
    label: "dog-portrait",
    image_url: "https://picsum.photos/id/237/512/912",
    prompt: "the dog turns its head and looks into the camera, gentle cinematic lighting",
  },
  {
    label: "mountain-landscape",
    image_url: "https://picsum.photos/id/1011/512/912",
    prompt: "slow aerial drone push-in over the mountain landscape, cinematic",
  },
  {
    label: "urban-street",
    image_url: "https://picsum.photos/id/1084/512/912",
    prompt: "the scene comes alive, people walk through the frame, cinematic",
  },
];

async function ensureDevProject(): Promise<string> {
  const supa = supabaseServer();
  const name = "GEN demo";
  const { data: existing } = await supa
    .from("projects")
    .select("id")
    .eq("name", name)
    .maybeSingle();
  if (existing?.id) return existing.id;
  const { data, error } = await supa.from("projects").insert({ name }).select("id").single();
  if (error || !data) throw new Error(`project seed failed: ${error?.message}`);
  return data.id;
}

async function ensureJob(projectId: string): Promise<string> {
  const supa = supabaseServer();
  const { data, error } = await supa
    .from("jobs")
    .insert({
      project_id: projectId,
      tool_name: "generate_video",
      status: "queued",
      params_json: { demo: "gen4" },
    })
    .select("id")
    .single();
  if (error || !data) throw new Error(`job seed failed: ${error?.message}`);
  return data.id;
}

type CaseResult = Case & {
  job_id: string;
  elapsed_s: number;
  video_url: string;
  duration_s: number;
  cogs_usd: number;
  head_status: number | string;
  ok: boolean;
  error?: string;
};

async function runCase(projectId: string, tc: Case): Promise<CaseResult> {
  const jobId = await ensureJob(projectId);
  const started = Date.now();
  const ctx: HandlerContext = {
    job_id: jobId,
    project_id: projectId,
    request_id: `gen4-${Date.now()}`,
    emitStage: async (stage, opts = {}) => {
      const elapsed = ((Date.now() - started) / 1000).toFixed(1);
      const pct = opts.pct !== undefined ? ` pct=${opts.pct}` : "";
      console.log(`[gen4 ${tc.label} ${elapsed}s] stage=${stage}${pct}`);
    },
  };

  try {
    const result: GenerateVideoOutput = await generateVideoHandler(
      {
        prompt: tc.prompt,
        duration_s: 5,
        aspect_ratio: "9:16",
        model: "wan-2.2",
        reference_image_url: tc.image_url,
      },
      ctx,
    );
    const elapsed_s = (Date.now() - started) / 1000;

    if (!result.video_url) throw new Error("video_url empty");
    if (!(result.duration_s > 0)) throw new Error(`duration_s invalid: ${result.duration_s}`);

    const head = await fetch(result.video_url, { method: "HEAD" });
    if (!head.ok) {
      return {
        ...tc,
        job_id: jobId,
        elapsed_s,
        video_url: result.video_url,
        duration_s: result.duration_s,
        cogs_usd: result.cogs_usd,
        head_status: head.status,
        ok: false,
        error: `HEAD ${head.status}`,
      };
    }

    return {
      ...tc,
      job_id: jobId,
      elapsed_s,
      video_url: result.video_url,
      duration_s: result.duration_s,
      cogs_usd: result.cogs_usd,
      head_status: head.status,
      ok: true,
    };
  } catch (err) {
    return {
      ...tc,
      job_id: jobId,
      elapsed_s: (Date.now() - started) / 1000,
      video_url: "",
      duration_s: 0,
      cogs_usd: 0,
      head_status: "n/a",
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

async function main() {
  const { values } = parseArgs({ options: { images: { type: "string" } } });
  let cases = DEFAULT_CASES;
  if (values.images) {
    const urls = values.images.split(",").map((s) => s.trim()).filter(Boolean);
    cases = urls.map((url, i) => ({
      label: `custom-${i + 1}`,
      image_url: url,
      prompt: DEFAULT_CASES[i % DEFAULT_CASES.length].prompt,
    }));
  }

  const projectId = await ensureDevProject();
  console.log(`[gen4] project=${projectId} running ${cases.length} i2v smokes`);

  const results: CaseResult[] = [];
  for (let i = 0; i < cases.length; i++) {
    const tc = cases[i];
    console.log(`\n[gen4] --- ${tc.label} (${tc.image_url}) ---`);
    const r = await runCase(projectId, tc);
    results.push(r);
    // Replicate throttles low-credit accounts at 6 req/min + burst 1.
    // Space the smoke conservatively so each prediction gets through.
    if (i < cases.length - 1) {
      const pauseS = 12;
      console.log(`[gen4] pausing ${pauseS}s for Replicate rate limit…`);
      await new Promise((r) => setTimeout(r, pauseS * 1000));
    }
  }

  console.log("\n[gen4] summary:");
  for (const r of results) {
    const tag = r.ok ? "PASS" : "FAIL";
    console.log(
      `  [${tag}] ${r.label} — ${r.elapsed_s.toFixed(1)}s, duration=${r.duration_s}s, cogs=$${r.cogs_usd}, head=${r.head_status}${r.error ? ", err=" + r.error : ""}`,
    );
    if (r.video_url) console.log(`         url: ${r.video_url}`);
  }

  const passed = results.filter((r) => r.ok).length;
  console.log(`\n[gen4] ${passed}/${results.length} passed`);
  if (passed < results.length) process.exit(1);
}

main().catch((err) => {
  console.error("[gen4] failed:", err);
  process.exit(1);
});
