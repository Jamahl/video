import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/db";

let serverClient: SupabaseClient<Database> | null = null;
let browserClient: SupabaseClient<Database> | null = null;

// Server-side: service role. Use only in API routes / server code.
export function supabaseServer(): SupabaseClient<Database> {
  if (serverClient) return serverClient;
  if (typeof window !== "undefined") {
    throw new Error("supabaseServer() must not be called from the browser");
  }
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    throw new Error(
      "Missing NEXT_PUBLIC_SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY. Fill .env.local per .env.example.",
    );
  }
  serverClient = createClient<Database>(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  return serverClient;
}

// Browser: anon key. Safe to ship to the client.
export function supabaseBrowser(): SupabaseClient<Database> {
  if (browserClient) return browserClient;
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !key) {
    throw new Error(
      "Missing NEXT_PUBLIC_SUPABASE_URL or NEXT_PUBLIC_SUPABASE_ANON_KEY in env.",
    );
  }
  browserClient = createClient<Database>(url, key);
  return browserClient;
}

// Frozen bucket names (SETUP-3). All signed URLs use a 1-hour TTL by default,
// exports use 24h so a share link doesn't expire mid-download.
export const BUCKETS = {
  videos: "videos",
  thumbs: "thumbs",
  masks: "masks",
  exports: "exports",
  audio: "audio",
  evals: "evals",
  depth: "depth",
  fixtures: "fixtures",
} as const;

export type BucketName = (typeof BUCKETS)[keyof typeof BUCKETS];

export const SIGNED_URL_TTL_SECONDS = {
  playback: 60 * 60,
  exports: 60 * 60 * 24,
  fixtures: 60 * 60 * 24 * 7,
} as const;
