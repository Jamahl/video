// DET-11: export_video tool handler.
//
// Last DET handler — produces a download-ready artifact in the `exports`
// bucket. Unlike the other DET tools this one does NOT insert a videos row;
// exports are terminal outputs, not versions. Return shape follows PRD §E.2:
// `{ download_url, size_mb }`. Handler surfaces extra metadata (container,
// max_width, bitrate_kbps, elapsed_ms) for COGS + FE hinting.
//
// Codec map:
//   mp4  → H.264 via libx264, AAC audio      (universal playback)
//   webm → VP9   via libvpx-vp9, Opus audio  (smaller, open-source)
//
// Optional aspect_ratio reuses DET-10's center-crop filter so a single
// export call can reframe + transcode at once.

import "server-only";
import { randomUUID } from "node:crypto";
import type { z } from "zod";

import { exportVideoInput } from "@/lib/tools/schemas";
import { BUCKETS, SIGNED_URL_TTL_SECONDS } from "@/lib/clients/supabase";
import { signStorageKey } from "@/lib/storage";
import {
  runFfmpeg,
  type FfmpegResultOutput,
  type RunFfmpegDeps,
} from "@/lib/det/ffmpeg";
import type { HandlerContext, HandlerFn } from "@/lib/tools/dispatch";
import { getVideo, type VideoRow } from "@/lib/repo/videos";

import { stageForwarder } from "./emit";
import { buildCenterCropFilter } from "@/lib/det/reframe/filters";
import type { AspectRatio } from "@/lib/det/reframe/dims";

export type ExportVideoInput = z.infer<typeof exportVideoInput>;

export type ExportVideoResult = {
  /** PRD-contract field — the 24h-TTL signed URL to download from. */
  download_url: string;
  size_mb: number;
  container: "mp4" | "webm";
  max_width: number;
  bitrate_kbps: number;
  aspect_ratio: AspectRatio | null;
  storage_key: string;
  elapsed_ms: number;
};

export type ExportVideoDeps = {
  ffmpeg?: RunFfmpegDeps;
  getVideo?: (id: string) => Promise<VideoRow | null>;
  signPlaybackUrl?: (storageKey: string) => Promise<string>;
};

export function makeExportVideoHandler(deps: ExportVideoDeps = {}): HandlerFn {
  const readVideo = deps.getVideo ?? ((id) => getVideo(id));
  const sign = deps.signPlaybackUrl ?? ((key) => signStorageKey(key));

  return async function exportVideoRun(rawArgs: unknown, ctx: HandlerContext) {
    const started = Date.now();
    const params = exportVideoInput.parse(rawArgs);

    const parent = await readVideo(params.video_id);
    if (!parent) throw new Error(`export_video: video ${params.video_id} not found`);
    if (!parent.storage_key) {
      throw new Error(`export_video: video ${parent.id} has no storage_key`);
    }
    if (parent.project_id !== ctx.project_id) {
      throw new Error(
        `export_video: video ${parent.id} belongs to project ${parent.project_id}, not ctx.project_id=${ctx.project_id}`,
      );
    }

    const parentUrl = await sign(parent.storage_key);
    const exportId = randomUUID();
    const outName = `export.${params.container}`;
    const outPath = `${parent.project_id}/${exportId}.${params.container}`;
    const storageKey = `${BUCKETS.exports}/${outPath}`;

    const filter = buildFilterChain(params.max_width, params.aspect_ratio);
    const codecArgs = buildCodecArgs(params.container, params.bitrate_kbps);

    const result = await runFfmpeg(
      [
        "-y",
        "-i",
        "in.mp4",
        "-vf",
        filter,
        ...codecArgs,
        "-movflags",
        "+faststart",
        outName,
      ],
      [{ url: parentUrl, name: "in.mp4" }],
      [
        {
          name: outName,
          bucket: BUCKETS.exports,
          storage_key: outPath,
          content_type: params.container === "mp4" ? "video/mp4" : "video/webm",
        },
      ],
      {
        emit: stageForwarder(ctx),
        job_id: ctx.job_id,
        tool_name: "export_video",
        deps: deps.ffmpeg,
        // 24h TTL on export URLs so a shared link doesn't die mid-download.
        signed_url_ttl_seconds: SIGNED_URL_TTL_SECONDS.exports,
        signal: ctx.signal,
      },
    );

    const out = firstOutput(result.outputs);
    const elapsed_ms = Date.now() - started;

    return {
      download_url: out.signed_url,
      size_mb: Math.round((out.size_bytes / (1024 * 1024)) * 100) / 100,
      container: params.container,
      max_width: params.max_width,
      bitrate_kbps: params.bitrate_kbps,
      aspect_ratio: params.aspect_ratio ?? null,
      storage_key: storageKey,
      elapsed_ms,
    } satisfies ExportVideoResult;
  };
}

export const exportVideoHandler = makeExportVideoHandler();

// --- filter + codec assembly ----------------------------------------------

/**
 * Build the -vf chain. Always scales so width ≤ max_width preserving aspect
 * (height snapped to even via scale `-2`). Optional aspect_ratio prepends
 * DET-10's center-crop filter so one call can reframe + export.
 *
 * Exposed for unit tests.
 */
export function buildFilterChain(
  maxWidth: number,
  aspectRatio: AspectRatio | undefined,
): string {
  const cap = `scale='min(iw\\,${maxWidth})':-2`;
  if (!aspectRatio) return cap;
  // Center-crop to the requested aspect first, then cap width. The crop
  // filter already scales to canonical dims — we overwrite that scale with
  // our max_width cap below.
  const cropChain = buildCenterCropFilter(aspectRatio);
  return `${cropChain},${cap}`;
}

/**
 * Per-container codec + bitrate args. Returned as a flat array ready to
 * splice into the ffmpeg command line. Exposed for unit tests.
 */
export function buildCodecArgs(
  container: "mp4" | "webm",
  bitrateKbps: number,
): string[] {
  const vBitrate = `${bitrateKbps}k`;
  if (container === "mp4") {
    return [
      "-c:v",
      "libx264",
      "-preset",
      "veryfast",
      "-pix_fmt",
      "yuv420p",
      "-b:v",
      vBitrate,
      "-maxrate",
      vBitrate,
      "-bufsize",
      `${bitrateKbps * 2}k`,
      "-c:a",
      "aac",
      "-b:a",
      "192k",
    ];
  }
  // webm / vp9. Single-pass `good` is fine for prototype quality; 2-pass
  // would roughly double encode time with a small bit-rate efficiency win.
  return [
    "-c:v",
    "libvpx-vp9",
    "-deadline",
    "good",
    "-cpu-used",
    "4",
    "-row-mt",
    "1",
    "-pix_fmt",
    "yuv420p",
    "-b:v",
    vBitrate,
    "-c:a",
    "libopus",
    "-b:a",
    "128k",
  ];
}

function firstOutput(outputs: FfmpegResultOutput[]): FfmpegResultOutput {
  const out = outputs[0];
  if (!out) throw new Error("export_video: ffmpeg produced no output");
  return out;
}
