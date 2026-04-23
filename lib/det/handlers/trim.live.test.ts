// DET-2 live integration test.
// Gated by RUN_LIVE=1. Seeds a real project + parent video in Supabase,
// runs trimHandler end-to-end, then asserts a derived child row exists
// with the correct parent linkage and a streamable signed URL.

import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { describe, it, expect, beforeAll, afterAll } from "vitest";

import ffmpegStaticPath from "ffmpeg-static";

import { BUCKETS, SIGNED_URL_TTL_SECONDS, supabaseServer } from "@/lib/clients/supabase";
import { trimHandler } from "./trim";
import { loadVideo } from "./videos";

const runLive = process.env.RUN_LIVE === "1";
const describeLive = runLive ? describe : describe.skip;

async function genClip(dst: string, seconds: number): Promise<void> {
  const bin = ffmpegStaticPath;
  if (!bin) throw new Error("ffmpeg-static missing");
  await new Promise<void>((resolve, reject) => {
    const proc = spawn(
      bin,
      [
        "-y",
        "-f",
        "lavfi",
        "-i",
        `testsrc=duration=${seconds}:size=320x240:rate=10`,
        "-pix_fmt",
        "yuv420p",
        dst,
      ],
      { stdio: ["ignore", "ignore", "pipe"] as const },
    );
    proc.on("error", reject);
    proc.on("close", (code: number | null) =>
      code === 0 ? resolve() : reject(new Error(`testsrc exited ${code}`)),
    );
  });
}

describeLive("trimHandler (live, RUN_LIVE=1)", () => {
  const supa = runLive ? supabaseServer() : null;
  let projectId = "";
  let parentId = "";
  let parentKey = "";
  let childKey = "";

  beforeAll(async () => {
    const dir = await mkdtemp(join(tmpdir(), "det-trim-live-"));
    const clip = join(dir, "src.mp4");
    await genClip(clip, 8);

    if (!supa) throw new Error("no supabase");

    const project = await supa
      .from("projects")
      .insert({ name: `__det-trim-${randomUUID().slice(0, 8)}` })
      .select()
      .single();
    if (project.error || !project.data) throw project.error ?? new Error("project insert failed");
    projectId = project.data.id;

    parentKey = `${projectId}/__det-trim-parent.mp4`;
    const upload = await supa.storage
      .from(BUCKETS.videos)
      .upload(parentKey, await readFile(clip), {
        upsert: true,
        contentType: "video/mp4",
      });
    if (upload.error) throw upload.error;

    const parent = await supa
      .from("videos")
      .insert({
        project_id: projectId,
        source_type: "upload",
        storage_key: `${BUCKETS.videos}/${parentKey}`,
        duration_s: 8,
        aspect_ratio: "4:3",
      })
      .select()
      .single();
    if (parent.error || !parent.data) throw parent.error ?? new Error("parent insert failed");
    parentId = parent.data.id;

    await rm(dir, { recursive: true, force: true });
  }, 120_000);

  afterAll(async () => {
    if (!supa) return;
    // Storage: best-effort clean-up (don't fail the suite on remove errors).
    await supa.storage.from(BUCKETS.videos).remove([parentKey, childKey].filter(Boolean))
      .catch(() => undefined);
    // Cascade: projects → videos → jobs via FK ON DELETE CASCADE.
    if (projectId) {
      await supa.from("projects").delete().eq("id", projectId);
    }
  }, 30_000);

  it("produces a derived child video row with parent linkage and a streamable URL", async () => {
    const result = await trimHandler(
      { video_id: parentId, start_s: 2, end_s: 5 },
      { tool_name: "trim" },
    );
    childKey = result.video_url.replace(/.*\/videos\//, "").split("?")[0];

    expect(result.parent_id).toBe(parentId);
    expect(result.duration_s).toBe(3);
    expect(result.video_url).toMatch(/^https?:\/\//);

    const child = await loadVideo(result.video_id);
    expect(child.parent_id).toBe(parentId);
    expect(child.source_type).toBe("derived");
    expect(Number(child.duration_s)).toBe(3);

    if (!supa) throw new Error("no supabase");
    // Re-sign from the child's storage_key — independent proof the key is live.
    const [, path] = child.storage_key!.split("/", 2);
    const signed = await supa.storage
      .from(BUCKETS.videos)
      .createSignedUrl(child.storage_key!.slice(BUCKETS.videos.length + 1), SIGNED_URL_TTL_SECONDS.playback);
    if (signed.error || !signed.data) throw signed.error ?? new Error("no sign");

    const res = await fetch(signed.data.signedUrl);
    expect(res.ok).toBe(true);
    const bytes = await res.arrayBuffer();
    expect(bytes.byteLength).toBeGreaterThan(0);
    // Silence unused warning — `path` is used implicitly by slice above.
    void path;
  }, 180_000);
});
