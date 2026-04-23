// Sample asset manifest (SETUP-2).
// Fixture videos live in the `fixtures` Supabase bucket. A pre-seeded asset set
// lets FE and ORC run a full mock pipeline without burning Replicate / OpenAI budget.
// Upload/populate lives in scripts/seed-fixtures.ts (owned by DB track, later).

import { BUCKETS } from "@/lib/clients/supabase";

export type SampleAsset = {
  id: string;
  label: string;
  bucket: keyof typeof BUCKETS;
  object_path: string;
  duration_s: number;
  aspect_ratio: "9:16" | "1:1" | "16:9" | "4:5";
  tags: string[];
};

export const SAMPLE_ASSETS: SampleAsset[] = [
  {
    id: "fx-gen-tokyo-woman",
    label: "Generated: woman in red jacket, Tokyo night (PRD Example 1)",
    bucket: "fixtures",
    object_path: "sample/mock-generate.mp4",
    duration_s: 10,
    aspect_ratio: "9:16",
    tags: ["generate_video", "wan-2.2", "night", "street"],
  },
  {
    id: "fx-edit-recolor-jacket",
    label: "Edited: jacket recolored green (PRD Example 3 success)",
    bucket: "fixtures",
    object_path: "sample/mock-edit-region-recolor.mp4",
    duration_s: 10,
    aspect_ratio: "9:16",
    tags: ["edit_region", "recolor", "success"],
  },
  {
    id: "fx-edit-insert-trex",
    label: "Edited: t-rex inserted behind tree (PRD Example 4, scene graph path)",
    bucket: "fixtures",
    object_path: "sample/mock-edit-region-insert.mp4",
    duration_s: 10,
    aspect_ratio: "9:16",
    tags: ["edit_region", "insert", "scene_graph"],
  },
  {
    id: "fx-upload-kitchen",
    label: "Upload: man cooking pasta, 3 shots, 16:9 (PRD Example 2 source)",
    bucket: "fixtures",
    object_path: "sample/mock-upload-kitchen.mp4",
    duration_s: 30,
    aspect_ratio: "16:9",
    tags: ["upload", "multi-shot", "cooking"],
  },
];

export function assetBySupabaseUri(uri: string): SampleAsset | undefined {
  // "supabase://{bucket}/{path}" convention used by mock-events payloads.
  const m = /^supabase:\/\/([^/]+)\/(.+)$/.exec(uri);
  if (!m) return undefined;
  const [, bucket, path] = m;
  return SAMPLE_ASSETS.find(
    (a) => BUCKETS[a.bucket] === bucket && a.object_path === path,
  );
}
