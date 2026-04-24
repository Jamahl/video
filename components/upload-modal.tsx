"use client";

import { useCallback, useRef, useState } from "react";
import { Dialog } from "@base-ui/react/dialog";
import { Upload, X } from "lucide-react";
import { useRouter } from "next/navigation";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

const ACCEPT = ["video/mp4", "video/quicktime"];
const ACCEPT_EXT = /\.(mp4|mov|m4v|qt)$/i;

type Phase =
  | { kind: "idle" }
  | { kind: "requesting"; file: File }
  | { kind: "uploading"; file: File; pct: number }
  | { kind: "finalizing"; file: File }
  | { kind: "done"; file: File; videoId: string }
  | { kind: "error"; file?: File; message: string };

export function UploadModal({ projectId }: { projectId: string }) {
  const [open, setOpen] = useState(false);
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const [dragOver, setDragOver] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const xhrRef = useRef<XMLHttpRequest | null>(null);
  const router = useRouter();

  const resetAndClose = useCallback(() => {
    setOpen(false);
    setPhase({ kind: "idle" });
  }, []);

  const onFile = useCallback(
    async (file: File) => {
      if (!isVideo(file)) {
        setPhase({ kind: "error", file, message: `Unsupported file: ${file.type || file.name}` });
        return;
      }
      try {
        setPhase({ kind: "requesting", file });
        const reqRes = await fetch("/api/uploads/request", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            project_id: projectId,
            filename: file.name,
            content_type: file.type || "video/mp4",
          }),
        });
        if (!reqRes.ok) {
          throw new Error(await reqRes.text().catch(() => `signed url ${reqRes.status}`));
        }
        const { signedUrl, storage_key } = (await reqRes.json()) as {
          signedUrl: string;
          storage_key: string;
        };

        setPhase({ kind: "uploading", file, pct: 0 });
        await putWithProgress(signedUrl, file, (pct) =>
          setPhase({ kind: "uploading", file, pct }),
          (xhr) => (xhrRef.current = xhr),
        );

        setPhase({ kind: "finalizing", file });
        const finRes = await fetch("/api/uploads/finalize", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            project_id: projectId,
            storage_key,
            filename: file.name,
          }),
        });
        if (!finRes.ok) {
          throw new Error(await finRes.text().catch(() => `finalize ${finRes.status}`));
        }
        const { video } = (await finRes.json()) as { video: { id: string } };
        setPhase({ kind: "done", file, videoId: video.id });
        // Refresh server RSC so the version tree picks up the new row.
        router.refresh();
      } catch (err) {
        setPhase({
          kind: "error",
          file,
          message: err instanceof Error ? err.message : String(err),
        });
      } finally {
        xhrRef.current = null;
      }
    },
    [projectId, router],
  );

  const onDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragOver(false);
    const f = e.dataTransfer.files[0];
    if (f) void onFile(f);
  };

  return (
    <Dialog.Root open={open} onOpenChange={(o) => (o ? setOpen(true) : resetAndClose())}>
      <Dialog.Trigger
        render={
          <Button variant="outline" size="sm">
            <Upload data-icon="inline-start" />
            Upload
          </Button>
        }
      />
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-40 bg-black/50 backdrop-blur-sm" />
        <Dialog.Popup className="fixed left-1/2 top-1/2 z-50 w-[30rem] max-w-[92vw] -translate-x-1/2 -translate-y-1/2 rounded-lg border border-border bg-card p-5 shadow-xl outline-none">
          <div className="mb-4 flex items-start justify-between">
            <div>
              <Dialog.Title className="text-sm font-semibold">Upload a clip</Dialog.Title>
              <Dialog.Description className="mt-0.5 text-xs text-muted-foreground">
                MP4 / MOV. Stored in the private <code>videos</code> bucket.
              </Dialog.Description>
            </div>
            <Dialog.Close
              render={
                <Button variant="ghost" size="icon-sm" aria-label="Close" type="button">
                  <X />
                </Button>
              }
            />
          </div>

          <div
            data-region="dropzone"
            data-drag={dragOver ? "true" : "false"}
            onDragOver={(e) => {
              e.preventDefault();
              setDragOver(true);
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={onDrop}
            onClick={() => inputRef.current?.click()}
            role="button"
            tabIndex={0}
            aria-label="Choose or drop a video file"
            className={cn(
              "flex min-h-[7.5rem] cursor-pointer flex-col items-center justify-center rounded-md border-2 border-dashed px-4 py-6 text-center text-xs transition-colors",
              dragOver
                ? "border-primary/60 bg-primary/5 text-foreground"
                : "border-border text-muted-foreground hover:border-primary/40 hover:text-foreground",
            )}
          >
            <Upload className="mb-2 size-4" />
            <p>Drop a file or click to pick.</p>
            <p className="opacity-70">MP4 / MOV.</p>
            <input
              ref={inputRef}
              type="file"
              accept={ACCEPT.join(",")}
              className="sr-only"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void onFile(f);
                e.target.value = "";
              }}
            />
          </div>

          <PhaseReadout phase={phase} onRetry={() => setPhase({ kind: "idle" })} />

          <div className="mt-4 flex items-center justify-end gap-2">
            <Dialog.Close
              render={
                <Button type="button" variant="ghost" size="sm">
                  {phase.kind === "done" ? "Done" : "Cancel"}
                </Button>
              }
            />
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function PhaseReadout({
  phase,
  onRetry,
}: {
  phase: Phase;
  onRetry: () => void;
}) {
  if (phase.kind === "idle") return null;
  if (phase.kind === "error") {
    return (
      <div
        className="mt-3 rounded-md border border-destructive/40 bg-destructive/10 p-3 text-xs text-destructive"
        data-region="upload-error"
      >
        <p className="font-medium">Upload failed</p>
        <p className="mt-0.5 opacity-90">{phase.message}</p>
        <button
          type="button"
          onClick={onRetry}
          className="mt-2 underline opacity-90 hover:opacity-100"
        >
          Pick another file
        </button>
      </div>
    );
  }
  const pct =
    phase.kind === "uploading"
      ? Math.round(phase.pct * 100)
      : phase.kind === "done"
        ? 100
        : phase.kind === "finalizing"
          ? 100
          : 0;
  const label =
    phase.kind === "requesting"
      ? "Signing upload URL…"
      : phase.kind === "uploading"
        ? `Uploading ${phase.file.name}`
        : phase.kind === "finalizing"
          ? "Finalizing…"
          : `Uploaded ${phase.file.name}`;
  return (
    <div className="mt-3 text-xs" data-region="upload-progress" data-phase={phase.kind}>
      <div className="mb-1 flex items-baseline justify-between">
        <span className="truncate">{label}</span>
        <span
          className="font-mono tabular-nums text-muted-foreground"
          data-region="upload-pct"
        >
          {pct}%
        </span>
      </div>
      <div className="h-1.5 overflow-hidden rounded bg-muted">
        <div
          className={cn(
            "h-full bg-primary transition-[width] duration-150",
            phase.kind === "done" && "bg-emerald-500",
          )}
          style={{ width: `${pct}%` }}
        />
      </div>
    </div>
  );
}

function isVideo(file: File): boolean {
  if (ACCEPT.includes(file.type)) return true;
  if (file.type === "" && ACCEPT_EXT.test(file.name)) return true;
  return false;
}

function putWithProgress(
  url: string,
  file: File,
  onProgress: (pct: number) => void,
  capture: (xhr: XMLHttpRequest) => void,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    capture(xhr);
    xhr.open("PUT", url);
    xhr.setRequestHeader("x-upsert", "true");
    if (file.type) xhr.setRequestHeader("Content-Type", file.type);
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress(e.loaded / e.total);
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        onProgress(1);
        resolve();
      } else {
        reject(
          new Error(
            `upload ${xhr.status}: ${xhr.responseText.slice(0, 200) || "error"}`,
          ),
        );
      }
    };
    xhr.onerror = () => reject(new Error("upload network error"));
    xhr.onabort = () => reject(new DOMException("aborted", "AbortError"));
    xhr.send(file);
  });
}
