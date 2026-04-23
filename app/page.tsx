import { Button } from "@/components/ui/button";
import { Download } from "lucide-react";
import { VideoPlayer, type MaskOverlay } from "@/components/video-player";
import { SAMPLE_ASSETS } from "@/lib/fixtures/sample-assets";
import { getSignedUrl, parseSupabaseUri, toSupabaseUri } from "@/lib/storage";

// Resolves a fixture's supabase:// URI to a signed playback URL via DB-3.
// Force dynamic so each request signs a fresh URL.
export const dynamic = "force-dynamic";

// Synthetic mask demo so the overlay toggle has something to render before
// MASK-4 wires real masks. Half-opacity green rectangle = "jacket" region.
const DEMO_MASK_SVG = encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" preserveAspectRatio="xMidYMid meet"><rect x="32" y="38" width="36" height="40" rx="4" fill="#22c55e" fill-opacity="0.55"/></svg>`,
);
const DEMO_MASK: MaskOverlay = {
  src: `data:image/svg+xml;utf8,${DEMO_MASK_SVG}`,
  visible: true,
  opacity: 0.7,
};

async function resolveSamplePlaybackUrl(): Promise<string | null> {
  const sample = SAMPLE_ASSETS[0];
  const uri = toSupabaseUri(sample.bucket, sample.object_path);
  const parsed = parseSupabaseUri(uri);
  if (!parsed) return null;
  try {
    return await getSignedUrl(parsed.bucket, parsed.path);
  } catch {
    // Fixture not seeded yet (DB-3 ships helpers; seeding is a follow-up).
    return null;
  }
}

export default async function Home() {
  const src = await resolveSamplePlaybackUrl();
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
          <VideoPlayer
            src={src}
            maskOverlay={DEMO_MASK}
            className="max-w-3xl"
            emptyLabel="No video loaded — seed fixtures bucket to preview SAMPLE_ASSETS."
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
