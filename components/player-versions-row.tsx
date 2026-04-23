"use client";

import { useState } from "react";

import { VideoPlayer, type MaskOverlay } from "@/components/video-player";
import {
  VersionTree,
  type SerializedVersionTree,
} from "@/components/version-tree";

export type PlayerVersionsRowProps = {
  tree: SerializedVersionTree;
  signedUrls: Record<string, string>;
  initialCurrentId: string | null;
  maskOverlay?: MaskOverlay;
};

export function PlayerVersionsRow({
  tree,
  signedUrls,
  initialCurrentId,
  maskOverlay,
}: PlayerVersionsRowProps) {
  const [currentId, setCurrentId] = useState<string | null>(initialCurrentId);
  const src = currentId ? signedUrls[currentId] ?? null : null;
  return (
    <div className="grid min-h-0 grid-cols-[minmax(0,1fr)_320px] divide-x divide-border">
      <section
        aria-label="Player"
        className="flex min-h-0 items-center justify-center bg-zinc-950 p-6"
        data-region="player"
      >
        <VideoPlayer
          src={src}
          maskOverlay={maskOverlay}
          className="max-w-3xl"
          emptyLabel={
            tree.order.length === 0
              ? "Project has no videos yet."
              : "Selected version has no signed playback URL."
          }
        />
      </section>

      <aside
        aria-label="Versions"
        className="flex min-h-0 flex-col bg-card"
        data-region="versions"
      >
        <div className="border-b border-border px-4 py-3 text-xs font-medium uppercase tracking-wide text-muted-foreground">
          Versions
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto" data-region="versions-list">
          <VersionTree
            tree={tree}
            currentId={currentId}
            onSelect={setCurrentId}
          />
        </div>
      </aside>
    </div>
  );
}
