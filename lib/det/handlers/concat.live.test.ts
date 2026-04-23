// DET-4 live integration test (RUN_LIVE=1). Seeds two parent videos in
// Supabase with different resolutions, runs concatHandler, asserts the
// derived child has parent_id = first clip and streams back non-empty.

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
import { concatHandler } from "./concat";

const runLive = process.env.RUN_LIVE === "1";
const describeLive = runLive ? describe : describe.skip;

async function genClip(dst: string, seconds: number, size: string): Promise<void> {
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
        `testsrc=duration=${seconds}:size=${size}:rate=10`,
        "-f",
        "lavfi",
        "-i",
        `sine=frequency=440:duration=${seconds}`,
        "-shortest",
        "-pix_fmt",
        "yuv420p",
        dst,
      ],
      { stdio: ["ignore", "ignore", "pipe"] as const },
    );
    proc.on("error", reject);
    proc.on("close", (code: number | null) =>
      code === 0 ? resolve() : reject(new Error(`gen exited ${code}`)),
    );
  });
}

describeLive("concat handler (live, RUN_LIVE=1)", () => {
  const supa = runLive ? supabaseServer() : null;
  let projectId = "";
  let v1Id = "";
  let v2Id = "";
  const keys: string[] = [];

  beforeAll(async () => {
    if (!supa) throw new Error("no supabase");
    const dir = await mkdtemp(join(tmpdir(), "det-concat-live-"));
    const a = join(dir, "a.mp4");
    const b = join(dir, "b.mp4");
    await genClip(a, 2, "640x360");
    await genClip(b, 2, "320x320");

    const project = await supa
      .from("projects")
      .insert({ name: `__det-concat-${randomUUID().slice(0, 8)}` })
      .select()
      .single();
    if (project.error || !project.data) throw project.error ?? new Error("project insert");
    projectId = project.data.id;

    const upsert = async (path: string, bytes: Buffer, aspect: string, dur: number) => {
      const key = `${projectId}/${randomUUID().slice(0, 8)}.mp4`;
      keys.push(key);
      const up = await supa.storage.from(BUCKETS.videos).upload(key, bytes, {
        upsert: true,
        contentType: "video/mp4",
      });
      if (up.error) throw up.error;
      const row = await supa
        .from("videos")
        .insert({
          project_id: projectId,
          source_type: "upload",
          storage_key: `${BUCKETS.videos}/${key}`,
          duration_s: dur,
          aspect_ratio: aspect,
        })
        .select()
        .single();
      if (row.error || !row.data) throw row.error ?? new Error("video insert");
      return row.data.id;
    };

    v1Id = await upsert(a, await readFile(a), "16:9", 2);
    v2Id = await upsert(b, await readFile(b), "1:1", 2);

    await rm(dir, { recursive: true, force: true });
  }, 120_000);

  afterAll(async () => {
    if (!supa) return;
    if (keys.length) {
      await supa.storage.from(BUCKETS.videos).remove(keys).catch(() => undefined);
    }
    if (projectId) await supa.from("projects").delete().eq("id", projectId);
  }, 30_000);

  it("produces a derived child with parent_id=clip_ids[0] and a streamable URL", async () => {
    const ctx: HandlerContext = {
      project_id: projectId,
      request_id: `req-${randomUUID().slice(0, 8)}`,
      job_id: `job-${randomUUID().slice(0, 8)}`,
      emitStage: async () => undefined,
    };
    const result = (await concatHandler(
      { video_ids: [v1Id, v2Id] },
      ctx,
    )) as {
      video_id: string;
      parent_id: string;
      duration_s: number;
      video_url: string;
    };

    expect(result.parent_id).toBe(v1Id);
    expect(result.duration_s).toBe(4);
    expect(result.video_url).toMatch(/^https?:\/\//);

    const child = await getVideo(result.video_id);
    expect(child).not.toBeNull();
    expect(child?.parent_id).toBe(v1Id);
    expect(child?.source_type).toBe("derived");

    if (!supa) throw new Error("no supabase");
    const childKey = child!.storage_key!.slice(BUCKETS.videos.length + 1);
    keys.push(childKey);
    const signed = await supa.storage
      .from(BUCKETS.videos)
      .createSignedUrl(childKey, SIGNED_URL_TTL_SECONDS.playback);
    if (signed.error || !signed.data) throw signed.error ?? new Error("no sign");
    const res = await fetch(signed.data.signedUrl);
    expect(res.ok).toBe(true);
    expect((await res.arrayBuffer()).byteLength).toBeGreaterThan(0);
  }, 240_000);
});
