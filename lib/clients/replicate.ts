import "server-only";
import Replicate from "replicate";
import { env } from "@/lib/env";

let client: Replicate | null = null;

const MAX_429_RETRIES = 5;

async function fetchWith429Retry(
  input: Parameters<typeof fetch>[0],
  init?: Parameters<typeof fetch>[1],
): Promise<Response> {
  for (let attempt = 0; attempt <= MAX_429_RETRIES; attempt++) {
    const res = await fetch(input, init);
    if (res.status !== 429 || attempt === MAX_429_RETRIES) return res;
    const retryAfter = Number(res.headers.get("retry-after")) || 10;
    await new Promise((r) => setTimeout(r, (retryAfter + 1) * 1000));
  }
  return fetch(input, init);
}

export function replicate(): Replicate {
  if (client) return client;
  client = new Replicate({
    auth: env().REPLICATE_API_TOKEN,
    fetch: fetchWith429Retry as unknown as typeof fetch,
  });
  return client;
}
