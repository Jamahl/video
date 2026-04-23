import "server-only";
import { configure } from "@trigger.dev/sdk";
import { env } from "@/lib/env";

let configured = false;

export function triggerConfigured(): void {
  if (configured) return;
  configure({ secretKey: env().TRIGGER_SECRET_KEY });
  configured = true;
}

export { tasks } from "@trigger.dev/sdk";
