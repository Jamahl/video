"use client";

import { useCallback, useState } from "react";
import { Download, Loader2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { useCurrentVideoId } from "@/components/current-video-store";
import { parseSSE } from "@/components/chat/sse-parse";

type Phase =
  | { kind: "idle" }
  | { kind: "exporting"; stage: string; pct?: number }
  | { kind: "done"; url: string }
  | { kind: "error"; message: string };

export function ExportButton() {
  const videoId = useCurrentVideoId();
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });

  const exporting = phase.kind === "exporting";

  const onClick = useCallback(async () => {
    if (!videoId || exporting) return;
    setPhase({ kind: "exporting", stage: "queued" });
    try {
      const res = await fetch(`/api/videos/${videoId}/export`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ container: "mp4", max_width: 1080 }),
      });
      if (!res.ok || !res.body) {
        const detail = await res.text().catch(() => "");
        throw new Error(`export ${res.status}${detail ? `: ${detail}` : ""}`);
      }
      let finalPayload: { download_url?: string } | null = null;
      let sawError: string | null = null;
      for await (const ev of parseSSE(res.body)) {
        switch (ev.type) {
          case "job":
            setPhase({
              kind: "exporting",
              stage: ev.payload.stage ?? ev.payload.event,
              pct: ev.payload.pct,
            });
            break;
          case "message":
            try {
              finalPayload = JSON.parse(ev.content) as { download_url?: string };
            } catch {
              /* ignore */
            }
            break;
          case "error":
            sawError = ev.message;
            break;
          case "done":
            break;
        }
      }
      if (sawError) {
        setPhase({ kind: "error", message: sawError });
        return;
      }
      if (!finalPayload?.download_url) {
        setPhase({ kind: "error", message: "no download_url in export result" });
        return;
      }
      triggerBrowserDownload(finalPayload.download_url, `export-${videoId}.mp4`);
      setPhase({ kind: "done", url: finalPayload.download_url });
    } catch (err) {
      setPhase({
        kind: "error",
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }, [videoId, exporting]);

  const disabled = !videoId || exporting;
  const label = labelFor(phase);
  return (
    <div className="flex items-center gap-2" data-region="export-button">
      <Button
        variant="outline"
        size="sm"
        onClick={onClick}
        disabled={disabled}
        aria-label="Export MP4"
        data-phase={phase.kind}
      >
        {exporting ? (
          <Loader2 className="animate-spin" data-icon="inline-start" />
        ) : (
          <Download data-icon="inline-start" />
        )}
        {label}
      </Button>
      {phase.kind === "error" ? (
        <span
          className="max-w-[16rem] truncate text-[11px] text-destructive"
          title={phase.message}
          data-region="export-error"
        >
          {phase.message}
        </span>
      ) : null}
    </div>
  );
}

function labelFor(phase: Phase): string {
  switch (phase.kind) {
    case "idle":
      return "Download MP4";
    case "exporting":
      return phase.pct !== undefined
        ? `${phase.stage} · ${Math.round(phase.pct)}%`
        : phase.stage;
    case "done":
      return "Downloaded";
    case "error":
      return "Retry export";
  }
}

function triggerBrowserDownload(url: string, suggestedName: string): void {
  const a = document.createElement("a");
  a.href = url;
  a.download = suggestedName;
  a.target = "_blank";
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  a.remove();
}
