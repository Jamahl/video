import { Button } from "@/components/ui/button";
import { Download } from "lucide-react";

export default function Home() {
  return (
    <div
      className="grid h-dvh w-screen grid-rows-[auto_minmax(0,1fr)_minmax(240px,38%)] bg-background text-foreground"
      data-region="root"
    >
      <header className="flex items-center justify-between border-b border-border px-6 py-3">
        <h1 className="text-sm font-medium">Untitled project</h1>
        <Button variant="outline" size="sm">
          <Download data-icon="inline-start" />
          Download MP4
        </Button>
      </header>

      <div className="grid min-h-0 grid-cols-[minmax(0,1fr)_320px] divide-x divide-border">
        <section
          aria-label="Player"
          className="flex min-h-0 items-center justify-center bg-zinc-950 p-6"
          data-region="player"
        >
          <div className="flex aspect-video w-full max-w-3xl items-center justify-center rounded-md border border-border/40 bg-black text-xs text-zinc-500">
            Player slot (FE-2)
          </div>
        </section>

        <aside
          aria-label="Versions"
          className="flex min-h-0 flex-col bg-card"
          data-region="versions"
        >
          <div className="border-b border-border px-4 py-3 text-xs font-medium uppercase tracking-wide text-muted-foreground">
            Versions
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto p-4 text-xs text-muted-foreground">
            Version tree slot (FE-4)
          </div>
        </aside>
      </div>

      <section
        aria-label="Chat"
        className="flex min-h-0 flex-col border-t border-border bg-card"
        data-region="chat"
      >
        <div className="border-b border-border px-4 py-3 text-xs font-medium uppercase tracking-wide text-muted-foreground">
          Chat
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto p-4 text-xs text-muted-foreground">
          Chat slot (FE-3)
        </div>
        <div className="border-t border-border p-3 text-xs text-muted-foreground">
          Composer slot (FE-3)
        </div>
      </section>
    </div>
  );
}
