// INTEL-1 accuracy harness.
// Runs describe_video against the 10 synthetic fixture clips in
// fixtures/intel-describe/, grades each result as pass/fail by keyword
// match, and writes docs/intel/describe-video-accuracy.md.
//
// Live: requires OPENAI_API_KEY. Does not touch Supabase — uses the
// in-memory VideosRepo so clips are served straight from disk.
//
// Usage (inside the INTEL worktree):
//   pnpm tsx scripts/intel/describe-accuracy.ts

import { readFile, writeFile, mkdir } from "node:fs/promises";
import { join, resolve, dirname } from "node:path";
import {
  describeVideo,
  memoryVideosRepo,
  type DescribeVideoOutput,
} from "@/lib/tools/describe-video";
import { sampleKeyframes, type SampledKeyframe } from "@/lib/intel/keyframes";
import type { VideoRow } from "@/lib/repo/videos";
import type { Json } from "@/types/db";

type ManifestClip = {
  id: string;
  file: string;
  label: string;
  keywords_any: string[];
};

type Manifest = {
  notes?: string[];
  clips: ManifestClip[];
};

type ClipResult = {
  clip: ManifestClip;
  output: DescribeVideoOutput | null;
  error: string | null;
  matched_keyword: string | null;
  pass: boolean;
  latency_ms: number;
};

async function main() {
  const root = resolve(__dirname, "..", "..");
  const fixturesDir = join(root, "fixtures", "intel-describe");
  const manifestPath = join(fixturesDir, "manifest.json");
  const reportPath = join(root, "docs", "intel", "describe-video-accuracy.md");

  const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as Manifest;
  const results: ClipResult[] = [];

  for (const clip of manifest.clips) {
    const clipPath = join(fixturesDir, clip.file);
    const fakeVideo: VideoRow = {
      id: clip.id,
      project_id: "accuracy-harness",
      // Point the in-memory repo directly at the local file; ffmpeg accepts
      // plain paths as `video_url`, so getPlaybackUrl returns it unchanged.
      video_url: clipPath,
      storage_key: null,
      duration_s: 3,
      aspect_ratio: "16:9",
      source_type: "upload",
      thumb_url: null,
      shot_metadata_json: {} as Json,
    };
    const repo = memoryVideosRepo([fakeVideo]);
    const t0 = Date.now();
    try {
      const out = await describeVideo(
        { video_id: clip.id, detail: "brief" },
        {
          repo,
          sampleFrames: async (url: string, n: number): Promise<SampledKeyframe[]> =>
            sampleKeyframes(url, { n }),
        },
      );
      const match = matchKeywords(clip.keywords_any, out);
      results.push({
        clip,
        output: out,
        error: null,
        matched_keyword: match,
        pass: match !== null,
        latency_ms: Date.now() - t0,
      });
      process.stdout.write(
        `${clip.id}: ${match ? "PASS" : "FAIL"} (${Date.now() - t0}ms) — ${out.summary.replace(/\s+/g, " ").slice(0, 120)}\n`,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      results.push({
        clip,
        output: null,
        error: msg,
        matched_keyword: null,
        pass: false,
        latency_ms: Date.now() - t0,
      });
      process.stdout.write(`${clip.id}: ERROR ${msg}\n`);
    }
  }

  const passed = results.filter((r) => r.pass).length;
  const total = results.length;
  const report = renderReport(results, passed, total);
  await mkdir(dirname(reportPath), { recursive: true });
  await writeFile(reportPath, report, "utf8");

  process.stdout.write(`\n${passed}/${total} passed — report: ${reportPath}\n`);
  process.exit(passed >= 7 ? 0 : 1);
}

function matchKeywords(
  keywords: string[],
  out: DescribeVideoOutput,
): string | null {
  const haystack = [
    out.summary,
    out.objects.join(" "),
    out.shots.map((s) => s.summary).join(" "),
  ]
    .join(" ")
    .toLowerCase();
  for (const kw of keywords) {
    if (haystack.includes(kw.toLowerCase())) return kw;
  }
  return null;
}

function renderReport(
  results: ClipResult[],
  passed: number,
  total: number,
): string {
  const lines: string[] = [];
  lines.push("# describe_video accuracy — INTEL-1");
  lines.push("");
  lines.push(
    "Run via `pnpm tsx scripts/intel/describe-accuracy.ts` inside the INTEL worktree.",
  );
  lines.push(
    "Passes when the summary, objects list, or shot summaries contain any",
  );
  lines.push(
    "`keywords_any` entry from `fixtures/intel-describe/manifest.json`.",
  );
  lines.push("");
  lines.push(
    `Result: **${passed} / ${total}** passed. PRD §INTEL-1 end requires ≥7/10.`,
  );
  lines.push("");
  lines.push(`Run timestamp (UTC): ${new Date().toISOString()}`);
  lines.push("");
  for (const r of results) {
    const flag = r.pass ? "PASS" : "FAIL";
    lines.push(`## ${r.clip.id} — ${flag}`);
    lines.push("");
    lines.push(`- **Label:** ${r.clip.label}`);
    lines.push(`- **Matched keyword:** ${r.matched_keyword ?? "—"}`);
    lines.push(`- **Latency:** ${r.latency_ms} ms`);
    if (r.error) {
      lines.push(`- **Error:** \`${r.error}\``);
    } else if (r.output) {
      lines.push(`- **Summary:** ${r.output.summary}`);
      lines.push(
        `- **Objects:** ${r.output.objects.length ? r.output.objects.join(", ") : "—"}`,
      );
      if (r.output.shots.length) {
        lines.push(`- **Shots:**`);
        for (const s of r.output.shots) {
          lines.push(`  - [${s.start_s}–${s.end_s}s] ${s.summary}`);
        }
      }
    }
    lines.push("");
  }
  return lines.join("\n");
}

main().catch((err) => {
  process.stderr.write(`${err instanceof Error ? err.stack : String(err)}\n`);
  process.exit(2);
});
