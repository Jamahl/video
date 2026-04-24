"use client";

import { useCallback, useEffect, useState } from "react";

import { VideoPlayer, type MaskOverlay } from "@/components/video-player";
import {
  VersionTree,
  type SerializedVersionTree,
} from "@/components/version-tree";
import { Button } from "@/components/ui/button";
import { Undo2 } from "lucide-react";
import { currentVideoStore } from "@/components/current-video-store";

export type PlayerVersionsRowProps = {
  tree: SerializedVersionTree;
  signedUrls: Record<string, string>;
  initialCurrentId: string | null;
};

type LatestMask = {
  mask_id: string;
  mask_url: string;
  object_description: string;
  source: string;
};

export function PlayerVersionsRow({
  tree,
  signedUrls,
  initialCurrentId,
}: PlayerVersionsRowProps) {
  const [currentId, setCurrentId] = useState<string | null>(initialCurrentId);
  const [latestMask, setLatestMask] = useState<LatestMask | null>(null);
  const [previousMask, setPreviousMask] = useState<LatestMask | null>(null);
  const [correcting, setCorrecting] = useState(false);
  const [correctError, setCorrectError] = useState<string | null>(null);
  const [showPrevious, setShowPrevious] = useState(false);

  const src = currentId ? signedUrls[currentId] ?? null : null;

  // Mirror currentId into the module store so the header Export button
  // can key off it without a shared provider.
  useEffect(() => {
    currentVideoStore.set(currentId);
  }, [currentId]);

  // Refresh latest mask whenever the selected video changes.
  useEffect(() => {
    if (!currentId) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`/api/videos/${currentId}/mask/latest`);
        if (cancelled) return;
        if (res.status === 404) {
          setLatestMask(null);
          setPreviousMask(null);
          setShowPrevious(false);
          return;
        }
        if (!res.ok) return;
        const data = (await res.json()) as LatestMask;
        setLatestMask(data);
        setPreviousMask(null);
        setShowPrevious(false);
      } catch {
        /* network blip — ignore */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [currentId]);

  const onMaskClick = useCallback(
    async (x_pct: number, y_pct: number, frame_t: number) => {
      if (!currentId || correcting) return;
      setCorrecting(true);
      setCorrectError(null);
      try {
        const res = await fetch("/api/mask/correct", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            video_id: currentId,
            x_pct,
            y_pct,
            frame_t,
            object_description: latestMask?.object_description,
          }),
        });
        if (!res.ok) {
          throw new Error(
            await res.text().catch(() => `correct ${res.status}`),
          );
        }
        const data = (await res.json()) as {
          mask_id: string;
          mask_url: string;
          sam2_selection_url?: string;
        };
        const next: LatestMask = {
          mask_id: data.mask_id,
          mask_url: data.mask_url,
          object_description: latestMask?.object_description ?? "",
          source: "point",
        };
        setPreviousMask(latestMask);
        setLatestMask(next);
        setShowPrevious(false);
      } catch (err) {
        setCorrectError(err instanceof Error ? err.message : String(err));
      } finally {
        setCorrecting(false);
      }
    },
    [currentId, correcting, latestMask],
  );

  const displayedMask = showPrevious ? previousMask : latestMask;
  const overlay: MaskOverlay | undefined = displayedMask
    ? { src: displayedMask.mask_url, opacity: 0.55, visible: true }
    : undefined;

  return (
    <div className="grid min-h-0 grid-cols-[minmax(0,1fr)_320px] divide-x divide-border">
      <section
        aria-label="Player"
        className="relative flex min-h-0 flex-col items-center justify-center bg-zinc-950 p-6"
        data-region="player"
      >
        <VideoPlayer
          src={src}
          maskOverlay={overlay}
          onMaskClick={latestMask ? onMaskClick : undefined}
          className="max-w-3xl"
          emptyLabel={
            tree.order.length === 0
              ? "Project has no videos yet."
              : "Selected version has no signed playback URL."
          }
        />
        <MaskStatus
          correcting={correcting}
          error={correctError}
          hasPrevious={Boolean(previousMask)}
          showPrevious={showPrevious}
          onTogglePrevious={() => setShowPrevious((s) => !s)}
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

function MaskStatus({
  correcting,
  error,
  hasPrevious,
  showPrevious,
  onTogglePrevious,
}: {
  correcting: boolean;
  error: string | null;
  hasPrevious: boolean;
  showPrevious: boolean;
  onTogglePrevious: () => void;
}) {
  if (!correcting && !error && !hasPrevious) return null;
  return (
    <div
      className="mt-3 flex max-w-3xl items-center gap-3 self-center text-[11px]"
      data-region="mask-status"
    >
      {correcting ? (
        <span className="text-zinc-400">Regenerating mask…</span>
      ) : null}
      {error ? (
        <span
          className="rounded-md border border-destructive/40 bg-destructive/10 px-2 py-0.5 text-destructive"
          data-region="mask-correct-error"
        >
          {error}
        </span>
      ) : null}
      {hasPrevious ? (
        <Button
          variant="ghost"
          size="xs"
          onClick={onTogglePrevious}
          aria-pressed={showPrevious}
          className="text-zinc-300 hover:bg-white/10 hover:text-white"
          data-region="mask-before-after"
        >
          <Undo2 data-icon="inline-start" />
          {showPrevious ? "Showing previous" : "Show previous"}
        </Button>
      ) : null}
    </div>
  );
}
