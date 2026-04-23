import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { supabaseServer, BUCKETS, SIGNED_URL_TTL_SECONDS, type BucketName } from "@/lib/clients/supabase";
import type { Database } from "@/types/db";

// DB-3 storage helpers.
// All code routes through BUCKETS and SIGNED_URL_TTL_SECONDS from
// lib/clients/supabase.ts — never hard-code a bucket name or a TTL.
// These helpers use the server (service-role) client so they only run
// in route handlers, Trigger.dev tasks, and scripts.

type SupabaseServerClient = SupabaseClient<Database>;

// --- TTL policy ---------------------------------------------------------

// Which signed-URL TTL applies to a given bucket. Everything that isn't
// named here falls back to the generic `playback` TTL.
const BUCKET_TTL: Record<BucketName, keyof typeof SIGNED_URL_TTL_SECONDS> = {
  videos: "playback",
  thumbs: "playback",
  masks: "playback",
  exports: "exports",
  audio: "playback",
  evals: "playback",
  depth: "playback",
  fixtures: "fixtures",
};

/** Resolve the default TTL (seconds) for a bucket per frozen policy. */
export function defaultTtlSeconds(bucket: BucketName): number {
  return SIGNED_URL_TTL_SECONDS[BUCKET_TTL[bucket]];
}

// --- Signed URLs --------------------------------------------------------

export type SignedUrlOptions = {
  /** Override the default TTL for this bucket. Must be > 0. */
  expiresIn?: number;
  /**
   * If true, URL forces a download with the object's own filename; if a
   * string, the URL forces a download using that filename. Server-relayed
   * to Supabase storage `createSignedUrl` `download` option.
   */
  download?: string | boolean;
  /** Optional client override (test harness). Defaults to supabaseServer(). */
  client?: SupabaseServerClient;
};

/**
 * Get a signed playback URL for a single object in one of our private buckets.
 * TTL defaults to the per-bucket policy in SIGNED_URL_TTL_SECONDS.
 */
export async function getSignedUrl(
  bucket: BucketName,
  path: string,
  opts: SignedUrlOptions = {},
): Promise<string> {
  assertPath(path);
  const expiresIn = opts.expiresIn ?? defaultTtlSeconds(bucket);
  if (!Number.isFinite(expiresIn) || expiresIn <= 0) {
    throw new Error(`getSignedUrl: expiresIn must be > 0 (got ${String(expiresIn)})`);
  }
  const sb = opts.client ?? supabaseServer();
  const { data, error } = await sb.storage
    .from(bucket)
    .createSignedUrl(path, expiresIn, opts.download !== undefined ? { download: opts.download } : undefined);
  if (error || !data) {
    throw new Error(`signed URL failed for ${bucket}/${path}: ${error?.message ?? "no data"}`);
  }
  return data.signedUrl;
}

export type SignedUrlsEntry = { path: string; signedUrl: string | null; error: string | null };

/**
 * Batch variant. Returns a result per input path so callers can surface
 * partial failures without throwing out the whole list.
 */
export async function getSignedUrls(
  bucket: BucketName,
  paths: string[],
  opts: Omit<SignedUrlOptions, "download"> & { download?: string | boolean } = {},
): Promise<SignedUrlsEntry[]> {
  if (paths.length === 0) return [];
  for (const p of paths) assertPath(p);
  const expiresIn = opts.expiresIn ?? defaultTtlSeconds(bucket);
  const sb = opts.client ?? supabaseServer();
  const { data, error } = await sb.storage
    .from(bucket)
    .createSignedUrls(paths, expiresIn, opts.download !== undefined ? { download: opts.download } : undefined);
  if (error || !data) {
    throw new Error(`batch signed URL failed for ${bucket}: ${error?.message ?? "no data"}`);
  }
  return data.map((d) => ({
    path: d.path ?? "",
    signedUrl: d.signedUrl ?? null,
    error: d.error ?? null,
  }));
}

// --- Uploads ------------------------------------------------------------

export type UploadBody = ArrayBuffer | ArrayBufferView | Blob | Buffer | File | NodeJS.ReadableStream | ReadableStream<Uint8Array> | string;

export type UploadOptions = {
  /** MIME type. Strongly recommended — Supabase sets Content-Type from this. */
  contentType?: string;
  /** `Cache-Control` header. Default: 3600. */
  cacheControl?: string;
  /** If true, overwrite existing object at the same path. Default false. */
  upsert?: boolean;
  /** Optional client override (test harness). Defaults to supabaseServer(). */
  client?: SupabaseServerClient;
};

export type UploadResult = {
  bucket: BucketName;
  path: string;
  /** Fully qualified `<bucket>/<path>`, mirrors Supabase's `fullPath`. */
  fullPath: string;
  /** `supabase://<bucket>/<path>` — same URI scheme used by fixtures. */
  supabaseUri: string;
  /** Storage key suitable for `videos.storage_key`. */
  storageKey: string;
};

/**
 * Upload bytes to a bucket and return the canonical metadata the rest of
 * the system uses to refer to the object. Callers must sign the URL
 * separately via `getSignedUrl` when they need a playable link.
 */
export async function uploadObject(
  bucket: BucketName,
  path: string,
  body: UploadBody,
  opts: UploadOptions = {},
): Promise<UploadResult> {
  assertPath(path);
  const sb = opts.client ?? supabaseServer();
  const { data, error } = await sb.storage.from(bucket).upload(path, body as never, {
    contentType: opts.contentType,
    cacheControl: opts.cacheControl ?? "3600",
    upsert: opts.upsert ?? false,
  });
  if (error || !data) {
    throw new Error(`upload failed for ${bucket}/${path}: ${error?.message ?? "no data"}`);
  }
  return {
    bucket,
    path: data.path,
    fullPath: data.fullPath,
    supabaseUri: `supabase://${bucket}/${data.path}`,
    storageKey: `${bucket}/${data.path}`,
  };
}

/**
 * Sign an upload URL the caller (browser, Trigger.dev task, or external
 * worker) can PUT to directly. Useful when the object is large enough that
 * routing bytes through our API route is wasteful.
 */
export async function createSignedUploadUrl(
  bucket: BucketName,
  path: string,
  opts: { upsert?: boolean; client?: SupabaseServerClient } = {},
): Promise<{ signedUrl: string; token: string; path: string }> {
  assertPath(path);
  const sb = opts.client ?? supabaseServer();
  const { data, error } = await sb.storage
    .from(bucket)
    .createSignedUploadUrl(path, opts.upsert !== undefined ? { upsert: opts.upsert } : undefined);
  if (error || !data) {
    throw new Error(`createSignedUploadUrl failed for ${bucket}/${path}: ${error?.message ?? "no data"}`);
  }
  return data;
}

// --- Misc helpers -------------------------------------------------------

/** Delete a single object. Idempotent — Supabase returns success on missing paths. */
export async function removeObject(
  bucket: BucketName,
  path: string,
  opts: { client?: SupabaseServerClient } = {},
): Promise<void> {
  assertPath(path);
  const sb = opts.client ?? supabaseServer();
  const { error } = await sb.storage.from(bucket).remove([path]);
  if (error) throw new Error(`remove failed for ${bucket}/${path}: ${error.message}`);
}

/** Parse a `supabase://bucket/path` URI into its parts. */
export function parseSupabaseUri(uri: string): { bucket: BucketName; path: string } | null {
  const m = /^supabase:\/\/([^/]+)\/(.+)$/.exec(uri);
  if (!m) return null;
  const [, b, path] = m;
  const bucket = BUCKET_BY_VALUE[b];
  if (!bucket) return null;
  return { bucket, path };
}

/** Build a canonical `supabase://bucket/path` URI. */
export function toSupabaseUri(bucket: BucketName, path: string): string {
  assertPath(path);
  return `supabase://${bucket}/${path}`;
}

/** Parse a `videos.storage_key` value (e.g. `videos/abc.mp4`). */
export function parseStorageKey(storageKey: string): { bucket: BucketName; path: string } | null {
  const slash = storageKey.indexOf("/");
  if (slash < 1) return null;
  const bucket = BUCKET_BY_VALUE[storageKey.slice(0, slash)];
  if (!bucket) return null;
  const path = storageKey.slice(slash + 1);
  if (!path) return null;
  return { bucket, path };
}

/**
 * Sign a playback URL from a `storage_key`. Convenience wrapper so callers
 * can hand off a DB row directly.
 */
export async function signStorageKey(
  storageKey: string,
  opts: SignedUrlOptions = {},
): Promise<string> {
  const parsed = parseStorageKey(storageKey);
  if (!parsed) throw new Error(`signStorageKey: malformed storage_key ${storageKey}`);
  return getSignedUrl(parsed.bucket, parsed.path, opts);
}

// --- internal -----------------------------------------------------------

const BUCKET_BY_VALUE: Record<string, BucketName> = Object.fromEntries(
  Object.values(BUCKETS).map((v) => [v, v] as const),
);

function assertPath(path: string): void {
  if (!path || typeof path !== "string") {
    throw new Error("storage path must be a non-empty string");
  }
  if (path.startsWith("/")) {
    throw new Error(`storage path must not start with '/': ${path}`);
  }
  if (path.includes("..")) {
    throw new Error(`storage path must not contain '..': ${path}`);
  }
}
