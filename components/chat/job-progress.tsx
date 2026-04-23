"use client";

import { CheckCircle2, CircleAlert, Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";
import type { JobThread } from "./types";

export function JobProgress({ job }: { job: JobThread }) {
  return (
    <div
      className="mt-2 rounded-md border border-border/60 bg-muted/40 px-3 py-2 text-xs"
      data-region="job-progress"
      data-job-id={job.jobId}
      data-status={job.status}
    >
      <div className="mb-1 flex items-center gap-2 font-mono text-[11px] text-muted-foreground">
        <StatusIcon status={job.status} />
        <span>{job.toolName}</span>
        <span className="opacity-50">·</span>
        <span className="opacity-70">{job.jobId}</span>
      </div>
      <ul className="space-y-0.5">
        {job.events.map((ev, i) => (
          <li key={i} className="flex items-baseline gap-2">
            <span
              className={cn(
                "min-w-[5.5rem] font-mono text-[10px] uppercase tracking-wide",
                ev.event === "failed"
                  ? "text-destructive"
                  : ev.event === "completed"
                    ? "text-emerald-600 dark:text-emerald-400"
                    : "text-muted-foreground",
              )}
            >
              {ev.stage ?? ev.event}
            </span>
            <span className="flex-1 text-foreground">
              {formatMessage(ev.message, ev.pct)}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function StatusIcon({ status }: { status: JobThread["status"] }) {
  if (status === "completed")
    return <CheckCircle2 className="size-3 text-emerald-500" />;
  if (status === "failed")
    return <CircleAlert className="size-3 text-destructive" />;
  return <Loader2 className="size-3 animate-spin text-muted-foreground" />;
}

function formatMessage(message: string | undefined, pct: number | undefined) {
  const parts: string[] = [];
  if (message) parts.push(message);
  if (typeof pct === "number") parts.push(`${Math.round(pct)}%`);
  return parts.join(" · ");
}
