import { NextResponse } from "next/server";
import { tasks } from "@trigger.dev/sdk";
import { triggerConfigured } from "@/lib/clients/trigger";
import type { helloTask } from "@/trigger/hello";

// INF-4 end condition: this route invokes the hello Trigger.dev task and
// returns its handle. Open the Trigger.dev dashboard for this run to see "ok".
export async function POST(req: Request) {
  triggerConfigured();
  const { name } = (await req.json().catch(() => ({ name: "world" }))) as {
    name?: string;
  };
  const handle = await tasks.trigger<typeof helloTask>("hello", { name });
  return NextResponse.json({ handle });
}
