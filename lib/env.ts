import "server-only";
import { z } from "zod";

const required = z.string().min(1);

const serverSchema = z.object({
  OPENAI_API_KEY: required,
  REPLICATE_API_TOKEN: required,
  NEXT_PUBLIC_SUPABASE_URL: required.url(),
  NEXT_PUBLIC_SUPABASE_ANON_KEY: required,
  SUPABASE_SERVICE_ROLE_KEY: required,
  TRIGGER_SECRET_KEY: required,
  TRIGGER_PROJECT_ID: required,
  SENTRY_DSN: z.string().optional(),
  ENABLE_LORA: z.string().optional().default("1"),
  ENABLE_FREEINIT: z.string().optional().default("1"),
  ENABLE_MASKED_CFG: z.string().optional().default("1"),
  ENABLE_TARGETED_RESAMPLE: z.string().optional().default("1"),
  RUN_LIVE: z.string().optional().default("0"),
});

export type ServerEnv = z.infer<typeof serverSchema>;

let cached: ServerEnv | null = null;

export function env(): ServerEnv {
  if (cached) return cached;
  const parsed = serverSchema.safeParse(process.env);
  if (!parsed.success) {
    const missing = parsed.error.issues
      .map((i) => `${i.path.join(".")}: ${i.message}`)
      .join("\n  ");
    throw new Error(
      `Invalid or missing env vars. Copy .env.example to .env.local and fill every key.\n  ${missing}`,
    );
  }
  cached = parsed.data;
  return cached;
}

export function flag(name: "ENABLE_LORA" | "ENABLE_FREEINIT" | "ENABLE_MASKED_CFG" | "ENABLE_TARGETED_RESAMPLE" | "RUN_LIVE"): boolean {
  return env()[name] === "1";
}

export const publicEnv = {
  get supabaseUrl() {
    return process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
  },
  get supabaseAnonKey() {
    return process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "";
  },
};
