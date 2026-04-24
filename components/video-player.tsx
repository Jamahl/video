"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  Eye,
  EyeOff,
  Maximize2,
  MousePointerClick,
  Pause,
  Play,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export function formatTime(s: number): string {
  if (!Number.isFinite(s) || s < 0) return "0:00";
  const m = Math.floor(s / 60);
  const sec = Math.floor(s % 60);
  return `${m}:${sec.toString().padStart(2, "0")}`;
}

export type MaskOverlay = {
  src: string;
  visible?: boolean;
  opacity?: number;
};

export type VideoPlayerProps = {
  src?: string | null;
  poster?: string;
  maskOverlay?: MaskOverlay;
  className?: string;
  emptyLabel?: string;
  /**
   * FE-7 · When supplied, enables a "correct mask" toggle in the controls.
   * Clicks on the video surface in correct-mode fire onMaskClick with the
   * normalized 0..100 % position and current time in seconds.
   */
  onMaskClick?: (x_pct: number, y_pct: number, frame_t: number) => void;
};

export function computeClickPct(
  ev: { clientX: number; clientY: number },
  rect: { left: number; top: number; width: number; height: number },
): { x_pct: number; y_pct: number } {
  const x = ((ev.clientX - rect.left) / rect.width) * 100;
  const y = ((ev.clientY - rect.top) / rect.height) * 100;
  return {
    x_pct: clamp(x, 0, 100),
    y_pct: clamp(y, 0, 100),
  };
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, n));
}

export function VideoPlayer({
  src,
  poster,
  maskOverlay,
  className,
  emptyLabel,
  onMaskClick,
}: VideoPlayerProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const [playing, setPlaying] = useState(false);
  const [current, setCurrent] = useState(0);
  const [duration, setDuration] = useState(0);
  const [showMask, setShowMask] = useState(maskOverlay?.visible ?? true);
  const [correcting, setCorrecting] = useState(false);

  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    const onTime = () => setCurrent(v.currentTime);
    const onMeta = () => setDuration(v.duration || 0);
    const onPlay = () => setPlaying(true);
    const onPause = () => setPlaying(false);
    v.addEventListener("timeupdate", onTime);
    v.addEventListener("loadedmetadata", onMeta);
    v.addEventListener("play", onPlay);
    v.addEventListener("pause", onPause);
    return () => {
      v.removeEventListener("timeupdate", onTime);
      v.removeEventListener("loadedmetadata", onMeta);
      v.removeEventListener("play", onPlay);
      v.removeEventListener("pause", onPause);
    };
  }, [src]);

  const toggle = useCallback(() => {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) void v.play().catch(() => {});
    else v.pause();
  }, []);

  const seek = useCallback((t: number) => {
    const v = videoRef.current;
    if (!v) return;
    v.currentTime = t;
    setCurrent(t);
  }, []);

  const fullscreen = useCallback(() => {
    const c = containerRef.current;
    if (!c) return;
    if (document.fullscreenElement) void document.exitFullscreen();
    else void c.requestFullscreen?.();
  }, []);

  if (!src) {
    return (
      <div
        ref={containerRef}
        className={cn(
          "flex aspect-video w-full items-center justify-center rounded-md border border-border/40 bg-black text-xs text-zinc-500",
          className,
        )}
        data-region="video-player-empty"
      >
        {emptyLabel ?? "No video loaded"}
      </div>
    );
  }

  return (
    <div
      ref={containerRef}
      className={cn(
        "group/player relative flex aspect-video w-full overflow-hidden rounded-md border border-border/40 bg-black",
        className,
      )}
      data-region="video-player"
    >
      <video
        ref={videoRef}
        src={src}
        poster={poster}
        className={cn(
          "absolute inset-0 h-full w-full object-contain",
          correcting && "cursor-crosshair",
        )}
        playsInline
        onClick={(e) => {
          if (correcting && onMaskClick) {
            const rect = (e.currentTarget as HTMLVideoElement).getBoundingClientRect();
            const { x_pct, y_pct } = computeClickPct(e, rect);
            onMaskClick(x_pct, y_pct, videoRef.current?.currentTime ?? 0);
            return;
          }
          toggle();
        }}
      />
      {maskOverlay && showMask ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={maskOverlay.src}
          alt=""
          aria-hidden
          className="pointer-events-none absolute inset-0 h-full w-full object-contain mix-blend-screen"
          style={{ opacity: (maskOverlay.opacity ?? 0.6) * (correcting ? 0.6 : 1) }}
          data-region="mask-overlay"
        />
      ) : null}

      {correcting ? (
        <div
          className="pointer-events-none absolute left-1/2 top-3 -translate-x-1/2 rounded-md bg-black/70 px-3 py-1.5 text-[11px] text-zinc-100"
          data-region="mask-correct-banner"
        >
          Click the object to correct the mask.
        </div>
      ) : null}

      <div
        className="absolute inset-x-0 bottom-0 flex items-center gap-2 bg-gradient-to-t from-black/80 to-transparent px-3 pt-6 pb-2 text-zinc-100"
        data-region="player-controls"
      >
        <Button
          variant="ghost"
          size="icon-sm"
          onClick={toggle}
          aria-label={playing ? "Pause" : "Play"}
          className="text-zinc-100 hover:bg-white/10 hover:text-white"
        >
          {playing ? <Pause /> : <Play />}
        </Button>

        <div className="font-mono text-[11px] tabular-nums">
          {formatTime(current)} / {formatTime(duration)}
        </div>

        <input
          type="range"
          min={0}
          max={duration || 0}
          step={0.05}
          value={current}
          onChange={(e) => seek(Number(e.target.value))}
          aria-label="Scrub"
          className="flex-1 accent-white"
        />

        {maskOverlay ? (
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={() => setShowMask((s) => !s)}
            aria-label={showMask ? "Hide mask" : "Show mask"}
            aria-pressed={showMask}
            className="text-zinc-100 hover:bg-white/10 hover:text-white"
          >
            {showMask ? <Eye /> : <EyeOff />}
          </Button>
        ) : null}

        {onMaskClick ? (
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={() => setCorrecting((c) => !c)}
            aria-label={correcting ? "Exit correct mode" : "Correct mask"}
            aria-pressed={correcting}
            className={cn(
              "text-zinc-100 hover:bg-white/10 hover:text-white",
              correcting && "bg-white/20 text-white",
            )}
            title="Click a point on the object to regenerate the mask"
          >
            <MousePointerClick />
          </Button>
        ) : null}

        <Button
          variant="ghost"
          size="icon-sm"
          onClick={fullscreen}
          aria-label="Fullscreen"
          className="text-zinc-100 hover:bg-white/10 hover:text-white"
        >
          <Maximize2 />
        </Button>
      </div>
    </div>
  );
}
