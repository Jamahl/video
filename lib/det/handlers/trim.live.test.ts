// DET-2 live integration test (RUN_LIVE=1).
// Seeds a real project + parent video in Supabase, runs the dispatcher-
// shaped trim handler, then verifies the derived child row + streamable URL.

import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { describe, it, expect, beforeAll, afterAll } from "vitest";

import ffmpegStaticPath from "ffmpeg-static";

import { BUCKETS, SIGNED_URL_TTL_SECONDS, supabaseServer } from "@/lib/clients/supabase";
import type { HandlerContext } from "@/lib/tools/dispatch";
import { getVideo } from "@/lib/repo/videos";
import { trimHandler } from "./trim";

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

function liveCtx(project_id: string): HandlerContext {
  return {
    project_id,
    request_id: `req-${randomUUID().slice(0, 8)}`,
    job_id: `job-${randomUUID().slice(0, 8)}`,
    emitStage: async () => undefined,
  };
}

describeLive("trim handler (live, RUN_LIVE=1)", () => {
  const supa = runLive ? supabaseServer() : null;
  let projectId = "";
  let parentId = "";
  let parentKey = "";
  let childKey = "";

  beforeAll(async () => {
    if (!supa) throw new Error("no supabase");

    const dir = await mkdtemp(join(tmpdir(), "det-trim-live-"));
    const clip = join(dir, "src.mp4");
    await genClip(clip, 8);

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
      .upload(parentKey, await readFile(clip), { upsert: true, contentType: "video/mp4" });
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
    await supa.storage
      .from(BUCKETS.videos)
      .remove([parentKey, childKey].filter(Boolean))
      .catch(() => undefined);
    if (projectId) await supa.from("projects").delete().eq("id", projectId);
  }, 30_000);

  it("creates a derived child row and streams the trimmed output", async () => {
    const ctx = liveCtx(projectId);
    const result = (await trimHandler(
      { video_id: parentId, start_s: 2, end_s: 5 },
      ctx,
    )) as { video_id: string; parent_id: string; duration_s: number; video_url: string; storage_key: string };

    expect(result.parent_id).toBe(parentId);
    expect(result.duration_s).toBe(3);
    expect(result.video_url).toMatch(/^https?:\/\//);

    const child = await getVideo(result.video_id);
    expect(child).not.toBeNull();
    expect(child?.parent_id).toBe(parentId);
    expect(child?.source_type).toBe("derived");
    expect(Number(child?.duration_s)).toBe(3);

    if (!supa) throw new Error("no supabase");
    const childObjectPath = child!.storage_key!.slice(BUCKETS.videos.length + 1);
    childKey = childObjectPath;
    const signed = await supa.storage
      .from(BUCKETS.videos)
      .createSignedUrl(childObjectPath, SIGNED_URL_TTL_SECONDS.playback);
    if (signed.error || !signed.data) throw signed.error ?? new Error("no sign");
    const res = await fetch(signed.data.signedUrl);
    expect(res.ok).toBe(true);
    const bytes = await res.arrayBuffer();
    expect(bytes.byteLength).toBeGreaterThan(0);
  }, 180_000);
});
