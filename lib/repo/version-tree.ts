import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { supabaseServer } from "@/lib/clients/supabase";
import type { Database } from "@/types/db";

// DB-5 — pure DB helpers that walk videos.parent_id edges.
//
// FE-4 (version tree sidebar) consumes these. The shape choices here are
// pinned to what FE-4 needs per TASKS.md §FE-4 + PRD §7 / §15 (DAG render,
// current highlight, click-to-load, right-click-to-compare).

type Client = SupabaseClient<Database>;

export type VideoRow = Database["public"]["Tables"]["videos"]["Row"];

export type RepoOptions = { client?: Client };

/** Safety cap on iterative walks. Throws if a cycle or unexpectedly deep tree is hit. */
export const MAX_TREE_DEPTH = 64;

/** Node shape returned by getVersionTree. children[] are ids of direct descendants. */
export type VersionTreeNode = {
  video: VideoRow;
  children: string[];
};

/** Tree structure keyed by video id. Each entry contains the row + direct-child ids. */
export type VersionTree = {
  roots: string[];
  nodes: Record<string, VersionTreeNode>;
};

// listAncestors — root-first order: [root, ..., parent, self]. Single node with no parent returns [self].
export async function listAncestors(
  videoId: string,
  opts: RepoOptions = {},
): Promise<VideoRow[]> {
  const sb = opts.client ?? supabaseServer();
  const chainLeafFirst: VideoRow[] = [];
  const seen = new Set<string>();
  let cursor: string | null = videoId;
  let depth = 0;
  while (cursor) {
    if (depth++ > MAX_TREE_DEPTH) {
      throw new Error(
        `listAncestors(${videoId}) exceeded MAX_TREE_DEPTH=${MAX_TREE_DEPTH}`,
      );
    }
    if (seen.has(cursor)) {
      throw new Error(`listAncestors: cycle detected at ${cursor}`);
    }
    seen.add(cursor);
    const res = await sb
      .from("videos")
      .select("*")
      .eq("id", cursor)
      .maybeSingle();
    if (res.error) {
      throw new Error(`listAncestors(${videoId}) failed at ${cursor}: ${res.error.message}`);
    }
    const row = res.data as VideoRow | null;
    if (!row) break;
    chainLeafFirst.push(row);
    cursor = row.parent_id ?? null;
  }
  return chainLeafFirst.reverse();
}

/**
 * listDescendants — full subtree rooted at videoId, BFS order, root first.
 * Iterative walk using listByParent until no more children; capped at
 * MAX_TREE_DEPTH to keep a bad parent_id cycle from hanging the process.
 */
export async function listDescendants(
  videoId: string,
  opts: RepoOptions = {},
): Promise<VideoRow[]> {
  const sb = opts.client ?? supabaseServer();
  const { data: root, error: rootErr } = await sb
    .from("videos")
    .select("*")
    .eq("id", videoId)
    .maybeSingle();
  if (rootErr) {
    throw new Error(`listDescendants(${videoId}) failed: ${rootErr.message}`);
  }
  if (!root) return [];

  const out: VideoRow[] = [root];
  const seen = new Set<string>([root.id]);
  let frontier: string[] = [root.id];
  let depth = 0;
  while (frontier.length > 0) {
    if (depth++ > MAX_TREE_DEPTH) {
      throw new Error(
        `listDescendants(${videoId}) exceeded MAX_TREE_DEPTH=${MAX_TREE_DEPTH}`,
      );
    }
    const { data, error } = await sb
      .from("videos")
      .select("*")
      .in("parent_id", frontier);
    if (error) {
      throw new Error(`listDescendants(${videoId}) failed at depth ${depth}: ${error.message}`);
    }
    const next: string[] = [];
    for (const row of data ?? []) {
      if (seen.has(row.id)) continue;
      seen.add(row.id);
      out.push(row);
      next.push(row.id);
    }
    frontier = next;
  }
  return out;
}

/**
 * getVersionTree — full DAG for a project. FE-4 consumes this: renders a tree
 * of `{video, children}` with current highlight. `roots` is the list of video
 * ids that have no parent within the project (i.e. uploads or generations
 * whose source is external). Shape keyed by id so FE can do O(1) lookup when
 * walking click-to-load paths or building compare views.
 */
export async function getVersionTree(
  projectId: string,
  opts: RepoOptions = {},
): Promise<VersionTree> {
  const sb = opts.client ?? supabaseServer();
  const { data, error } = await sb
    .from("videos")
    .select("*")
    .eq("project_id", projectId)
    .order("created_at", { ascending: true });
  if (error) {
    throw new Error(`getVersionTree(${projectId}) failed: ${error.message}`);
  }
  const rows = data ?? [];
  const nodes: Record<string, VersionTreeNode> = {};
  for (const row of rows) {
    nodes[row.id] = { video: row, children: [] };
  }
  const roots: string[] = [];
  for (const row of rows) {
    const parent = row.parent_id;
    if (parent && nodes[parent]) {
      nodes[parent].children.push(row.id);
    } else {
      // No parent, or parent lives outside this project — treat as root.
      roots.push(row.id);
    }
  }
  return { roots, nodes };
}
