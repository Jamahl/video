import { createHash } from "node:crypto";

// Stable request fingerprint. Used to key `videos.shot_metadata_json.cache`.
// Bump PROMPT_VERSION whenever the prompt template changes so stale rows
// are recomputed instead of served silently.
export const VISION_DESCRIBER_PROMPT_VERSION = "v1";

export type DescribeVideoHashInput = {
  tool: "describe_video";
  video_id: string;
  storage_key: string | null;
  detail: "brief" | "full";
  n_keyframes: number;
  prompt_version: string;
};

export function describeVideoRequestHash(input: Omit<DescribeVideoHashInput, "tool" | "prompt_version">): string {
  const canonical: DescribeVideoHashInput = {
    tool: "describe_video",
    prompt_version: VISION_DESCRIBER_PROMPT_VERSION,
    ...input,
  };
  const body = JSON.stringify(
    canonical,
    Object.keys(canonical).sort() as (keyof DescribeVideoHashInput)[],
  );
  return createHash("sha256").update(body).digest("hex").slice(0, 32);
}
