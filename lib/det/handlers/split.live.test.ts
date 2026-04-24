// DET-5 live integration test (RUN_LIVE=1). Seeds a 6s parent in Supabase,
// splits at [2, 4], asserts 3 derived child rows with correct start_s +
// duration_s and streamable URLs.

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
import { splitHandler } from "./split";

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

describeLive("split handler (live, RUN_LIVE=1)", () => {
  const supa = runLive ? supabaseServer() : null;
  let projectId = "";
  let parentId = "";
  const keys: string[] = [];

  beforeAll(async () => {
    if (!supa) throw new Error("no supabase");
    const dir = await mkdtemp(join(tmpdir(), "det-split-live-"));
    const src = join(dir, "src.mp4");
    await genClip(src, 6);

    const project = await supa
      .from("projects")
      .insert({ name: `__det-split-${randomUUID().slice(0, 8)}` })
      .select()
      .single();
    if (project.error || !project.data) throw project.error ?? new Error("project insert");
    projectId = project.data.id;

    const parentKey = `${projectId}/__det-split-parent.mp4`;
    keys.push(parentKey);
    const up = await supa.storage
      .from(BUCKETS.videos)
      .upload(parentKey, await readFile(src), { upsert: true, contentType: "video/mp4" });
    if (up.error) throw up.error;

    const parent = await supa
      .from("videos")
      .insert({
        project_id: projectId,
        source_type: "upload",
        storage_key: `${BUCKETS.videos}/${parentKey}`,
        duration_s: 6,
        aspect_ratio: "4:3",
      })
      .select()
      .single();
    if (parent.error || !parent.data) throw parent.error ?? new Error("parent insert");
    parentId = parent.data.id;

    await rm(dir, { recursive: true, force: true });
  }, 120_000);

  afterAll(async () => {
    if (!supa) return;
    if (keys.length) {
      await supa.storage.from(BUCKETS.videos).remove(keys).catch(() => undefined);
    }
    if (projectId) await supa.from("projects").delete().eq("id", projectId);
  }, 30_000);

  it("splits a 6s parent at [2, 4] into 3 child segments", async () => {
    const ctx: HandlerContext = {
      project_id: projectId,
      request_id: `req-${randomUUID().slice(0, 8)}`,
      job_id: `job-${randomUUID().slice(0, 8)}`,
      emitStage: async () => undefined,
    };
    const result = (await splitHandler(
      { video_id: parentId, split_points_s: [2, 4] },
      ctx,
    )) as {
      parent_id: string;
      video_ids: string[];
      segments: Array<{ video_id: string; start_s: number; duration_s: number }>;
    };

    expect(result.parent_id).toBe(parentId);
    expect(result.video_ids).toHaveLength(3);
    expect(result.segments.map((s) => [s.start_s, s.duration_s])).toEqual([
      [0, 2],
      [2, 2],
      [4, 2],
    ]);

    for (const seg of result.segments) {
      const child = await getVideo(seg.video_id);
      expect(child).not.toBeNull();
      expect(child?.parent_id).toBe(parentId);
      expect(child?.source_type).toBe("derived");
      expect(Number(child?.duration_s)).toBe(seg.duration_s);

      if (!supa) throw new Error("no supabase");
      const key = child!.storage_key!.slice(BUCKETS.videos.length + 1);
      keys.push(key);
      const signed = await supa.storage
        .from(BUCKETS.videos)
        .createSignedUrl(key, SIGNED_URL_TTL_SECONDS.playback);
      if (signed.error || !signed.data) throw signed.error ?? new Error("no sign");
      const res = await fetch(signed.data.signedUrl);
      expect(res.ok).toBe(true);
      expect((await res.arrayBuffer()).byteLength).toBeGreaterThan(0);
    }
  }, 240_000);
});
