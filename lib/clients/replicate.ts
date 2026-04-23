import "server-only";
import Replicate from "replicate";
import { env } from "@/lib/env";

let client: Replicate | null = null;

export function replicate(): Replicate {
  if (client) return client;
  client = new Replicate({ auth: env().REPLICATE_API_TOKEN });
  return client;
}
