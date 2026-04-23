// GEN-1 demo — Wan 2.2 end-to-end, exercising the real handler.
//
// Usage:
//   RUN_LIVE=1 pnpm tsx scripts/demo-gen1.ts
//   RUN_LIVE=1 pnpm tsx scripts/demo-gen1.ts --prompt "a red fox in snow" --duration 10 --aspect 9:16
//
// Inserts a dev project if missing, runs the handler directly (no
// Trigger.dev), prints every stage, and reports the signed playback URL
// and wall-clock elapsed. This is the artifact cited for the PRD Week-1
// gate ("10s 9:16 clip in under 3 min").

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";

// Hand-rolled .env.local loader (matches scripts/smoke-clients.ts).
try {
  const raw = readFileSync(join(process.cwd(), ".env.local"), "utf8");
  for (const line of raw.split("\n")) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
  }
} catch {
  console.warn("[demo] No .env.local found — relying on process env.");
}

import { supabaseServer } from "@/lib/clients/supabase";
import { generateVideoHandler } from "@/lib/tools/handlers/generate-video";
import type { LongToolContext } from "@/lib/tools/handler-types";

async function ensureDevProject(): Promise<string> {
  const supa = supabaseServer();
  const name = "GEN demo";
  const { data: existing } = await supa
    .from("projects")
    .select("id")
    .eq("name", name)
    .maybeSingle();
  if (existing?.id) return existing.id;
  const { data, error } = await supa
    .from("projects")
    .insert({ name })
    .select("id")
    .single();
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
      params_json: {},
    })
    .select("id")
    .single();
  if (error || !data) throw new Error(`job seed failed: ${error?.message}`);
  return data.id;
}

async function main() {
  const { values } = parseArgs({
    options: {
      prompt: { type: "string" },
      duration: { type: "string" },
      aspect: { type: "string" },
      model: { type: "string" },
    },
  });
  const prompt =
    values.prompt ??
    "a woman in a red jacket walking through tokyo at night, moody cinematic, 9:16";
  const duration_s = values.duration ? Number(values.duration) : 10;
  const aspect_ratio = (values.aspect ?? "9:16") as "9:16" | "16:9" | "1:1" | "4:5";
  const model = (values.model ?? "wan-2.2") as "wan-2.2" | "kling-2.1" | "veo-3";

  const projectId = await ensureDevProject();
  const jobId = await ensureJob(projectId);

  console.log(`[demo] project=${projectId} job=${jobId} model=${model}`);
  console.log(`[demo] prompt="${prompt}" duration=${duration_s}s aspect=${aspect_ratio}`);

  const started = Date.now();
  const ctx: LongToolContext = {
    job_id: jobId,
    project_id: projectId,
    tool_name: "generate_video",
    emit: async (msg) => {
      const elapsed = ((Date.now() - started) / 1000).toFixed(1);
      const tag = msg.stage ? `stage=${msg.stage}` : `event=${msg.event}`;
      const pct = msg.pct !== undefined ? ` pct=${msg.pct}` : "";
      const text = msg.message ? ` ${msg.message}` : "";
      console.log(`[demo ${elapsed}s] ${tag}${pct}${text}`);
    },
  };

  const result = await generateVideoHandler(
    { prompt, duration_s, aspect_ratio, model },
    ctx,
  );

  const elapsed = ((Date.now() - started) / 1000).toFixed(1);
  console.log(`\n[demo] DONE in ${elapsed}s`);
  console.log(`[demo] video_id=${result.video_id}`);
  console.log(`[demo] video_url=${result.video_url}`);
  console.log(`[demo] storage_key=${result.storage_key}`);
  console.log(`[demo] replicate_prediction_id=${result.replicate_prediction_id}`);
  console.log(`[demo] cogs_usd≈$${result.cogs_usd}`);
}

main().catch((err) => {
  console.error("[demo] failed:", err);
  process.exit(1);
});
