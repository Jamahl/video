import { Button } from "@/components/ui/button";
import { Download } from "lucide-react";

import { ChatPanel } from "@/components/chat/chat-panel";
import { GenerateModal } from "@/components/generate-modal";
import { PlayerVersionsRow } from "@/components/player-versions-row";
import { UploadModal } from "@/components/upload-modal";
import {
  pickInitialCurrent,
  serializeVersionTree,
} from "@/components/version-tree-serialize";
import { getVersionTree } from "@/lib/repo/version-tree";
import { signStorageKey } from "@/lib/storage";

// Tree fetch + signed URLs run per request; signed URLs only live an hour.
export const dynamic = "force-dynamic";

// DB-6 seed project.
const DEMO_PROJECT_ID = "00000000-0000-0000-0000-0000000f1xde";

type SearchParams = Promise<{
  project_id?: string | string[];
}>;

export default async function Home({
  searchParams,
}: {
  searchParams: SearchParams;
}) {
  const sp = await searchParams;
  const projectId =
    typeof sp.project_id === "string" ? sp.project_id : DEMO_PROJECT_ID;

  let signedUrls: Record<string, string> = {};
  let serialized = { roots: [], order: [], nodes: {} } as ReturnType<
    typeof serializeVersionTree
  >;
  let initialCurrentId: string | null = null;
  try {
    const tree = await getVersionTree(projectId);
    const entries = await Promise.all(
      Object.values(tree.nodes).map(async ({ video }) => {
        if (!video.storage_key) return [video.id, null] as const;
        try {
          const url = await signStorageKey(video.storage_key);
          return [video.id, url] as const;
        } catch {
          return [video.id, null] as const;
        }
      }),
    );
    signedUrls = Object.fromEntries(
      entries.filter(([, u]) => u !== null) as [string, string][],
    );
    serialized = serializeVersionTree(tree, (id) =>
      Boolean(signedUrls[id]),
    );
    initialCurrentId = pickInitialCurrent(tree);
  } catch {
    // Project missing or DB unreachable — fall through to empty state.
  }

  return (
    <div
      className="grid h-dvh w-screen grid-rows-[auto_minmax(0,1fr)_minmax(240px,38%)] bg-background text-foreground"
      data-region="root"
    >
      <header className="flex items-center justify-between border-b border-border px-6 py-3">
        <h1 className="text-sm font-medium">Untitled project</h1>
        <div className="flex items-center gap-2">
          <UploadModal projectId={projectId} />
          <GenerateModal />
          <Button variant="outline" size="sm">
            <Download data-icon="inline-start" />
            Download MP4
          </Button>
        </div>
      </header>

      <PlayerVersionsRow
        tree={serialized}
        signedUrls={signedUrls}
        initialCurrentId={initialCurrentId}
      />

      <section
        aria-label="Chat"
        className="min-h-0 border-t border-border bg-card"
        data-region="chat"
      >
        <ChatPanel />
      </section>
    </div>
  );
}
