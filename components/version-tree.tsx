"use client";

import { Film, ImageOff } from "lucide-react";
import { cn } from "@/lib/utils";

// JSON-safe slice of the DB-5 VersionTree shape. The repo lives in
// lib/repo/version-tree.ts and is server-only; this file is the
// FE-4 contract a server page can hand to the client component.
export type VersionNodeDTO = {
  id: string;
  prompt: string | null;
  source_type: string;
  created_at: string;
  duration_s: number | null;
  parent_id: string | null;
  hasPlayback: boolean;
};

export type SerializedVersionTree = {
  roots: string[];
  /** BFS order from each root — used for stable v1/v2/... labels. */
  order: string[];
  nodes: Record<string, { video: VersionNodeDTO; children: string[] }>;
};

export function VersionTree({
  tree,
  currentId,
  onSelect,
}: {
  tree: SerializedVersionTree;
  currentId: string | null;
  onSelect: (id: string) => void;
}) {
  if (tree.order.length === 0) {
    return (
      <div className="px-4 py-6 text-xs text-muted-foreground">
        No versions yet — generate or upload a clip to start a tree.
      </div>
    );
  }
  const indexById = new Map(tree.order.map((id, i) => [id, i + 1] as const));
  return (
    <ul className="space-y-0.5 px-2 py-2">
      {tree.roots.map((rootId) => (
        <NodeRow
          key={rootId}
          id={rootId}
          depth={0}
          tree={tree}
          currentId={currentId}
          onSelect={onSelect}
          indexById={indexById}
        />
      ))}
    </ul>
  );
}

function NodeRow({
  id,
  depth,
  tree,
  currentId,
  onSelect,
  indexById,
}: {
  id: string;
  depth: number;
  tree: SerializedVersionTree;
  currentId: string | null;
  onSelect: (id: string) => void;
  indexById: Map<string, number>;
}) {
  const node = tree.nodes[id];
  if (!node) return null;
  const isCurrent = id === currentId;
  const idx = indexById.get(id) ?? 0;
  return (
    <li>
      <button
        type="button"
        onClick={() => onSelect(id)}
        aria-current={isCurrent ? "true" : undefined}
        title={node.video.prompt ?? id}
        className={cn(
          "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors",
          isCurrent
            ? "bg-primary/10 text-foreground ring-1 ring-primary/30"
            : "text-muted-foreground hover:bg-muted hover:text-foreground",
        )}
        style={{ paddingLeft: 8 + depth * 12 }}
        data-region="version-node"
        data-current={isCurrent ? "true" : "false"}
      >
        {node.video.hasPlayback ? (
          <Film className={cn("size-3.5 shrink-0", isCurrent && "text-primary")} />
        ) : (
          <ImageOff className="size-3.5 shrink-0 opacity-60" />
        )}
        <span
          className={cn(
            "min-w-[2.25rem] font-mono text-[10px] uppercase tracking-wide",
            isCurrent ? "text-primary" : "opacity-70",
          )}
        >
          v{idx}
        </span>
        <span className="flex-1 truncate">
          {summarize(node.video)}
        </span>
      </button>
      {node.children.length > 0 ? (
        <ul className="space-y-0.5">
          {node.children.map((childId) => (
            <NodeRow
              key={childId}
              id={childId}
              depth={depth + 1}
              tree={tree}
              currentId={currentId}
              onSelect={onSelect}
              indexById={indexById}
            />
          ))}
        </ul>
      ) : null}
    </li>
  );
}

function summarize(v: VersionNodeDTO): string {
  if (v.prompt) return v.prompt;
  if (v.source_type === "upload") return "Upload";
  if (v.source_type === "generation") return "Generated clip";
  return v.source_type;
}
