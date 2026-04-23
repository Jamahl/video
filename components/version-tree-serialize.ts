import type { VersionTree } from "@/lib/repo/version-tree";
import type { SerializedVersionTree, VersionNodeDTO } from "./version-tree";

// Walks DB-5's VersionTree into a JSON-safe shape that the client component
// can render. Caller provides which video ids have a signed URL ready so the
// row can show a "no playback" state for stragglers without leaking URLs.
export function serializeVersionTree(
  tree: VersionTree,
  hasPlaybackById: (id: string) => boolean,
): SerializedVersionTree {
  const nodes: SerializedVersionTree["nodes"] = {};
  for (const [id, node] of Object.entries(tree.nodes)) {
    const v = node.video;
    const dto: VersionNodeDTO = {
      id: v.id,
      prompt: v.prompt,
      source_type: v.source_type,
      created_at: v.created_at,
      duration_s: v.duration_s,
      parent_id: v.parent_id,
      hasPlayback: hasPlaybackById(v.id),
    };
    nodes[id] = { video: dto, children: node.children };
  }
  return { roots: tree.roots, order: bfsOrder(tree), nodes };
}

// Returns video ids in deterministic BFS order from each root, roots first.
// FE labels v1/v2/... from this so user-facing version numbers don't shuffle
// when two siblings land at the same created_at instant.
export function bfsOrder(tree: VersionTree): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const queue: string[] = [...tree.roots];
  while (queue.length > 0) {
    const id = queue.shift()!;
    if (seen.has(id)) continue;
    seen.add(id);
    const node = tree.nodes[id];
    if (!node) continue;
    out.push(id);
    for (const childId of node.children) {
      if (!seen.has(childId)) queue.push(childId);
    }
  }
  return out;
}

// Pick the freshest leaf so the user lands on the latest output by default.
// Falls back to the freshest node overall, then null.
export function pickInitialCurrent(tree: VersionTree): string | null {
  const ids = Object.keys(tree.nodes);
  if (ids.length === 0) return null;
  const leaves = ids.filter((id) => tree.nodes[id].children.length === 0);
  const candidates = leaves.length > 0 ? leaves : ids;
  candidates.sort((a, b) =>
    tree.nodes[b].video.created_at.localeCompare(
      tree.nodes[a].video.created_at,
    ),
  );
  return candidates[0] ?? null;
}
