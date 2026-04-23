// INF-3 end condition: calls one trivial op per provider. Exits 0 on full success.
// Run: `pnpm smoke:clients`. Requires every key in .env.local.

import { readFileSync } from "node:fs";
import { join } from "node:path";

// Hand-roll .env.local load so this script runs without a dev server or extra deps.
try {
  const raw = readFileSync(join(process.cwd(), ".env.local"), "utf8");
  for (const line of raw.split("\n")) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
  }
} catch {
  console.warn("No .env.local found — relying on process env.");
}

type Probe = { name: string; run: () => Promise<string> };

const probes: Probe[] = [
  {
    name: "OpenAI /v1/models",
    run: async () => {
      const r = await fetch("https://api.openai.com/v1/models", {
        headers: { Authorization: `Bearer ${process.env.OPENAI_API_KEY ?? ""}` },
      });
      if (!r.ok) throw new Error(`${r.status} ${await r.text()}`);
      const j = (await r.json()) as { data?: Array<{ id: string }> };
      return `ok — sample model: ${j.data?.[0]?.id ?? "(empty list)"}`;
    },
  },
  {
    name: "Replicate /v1/account",
    run: async () => {
      const r = await fetch("https://api.replicate.com/v1/account", {
        headers: { Authorization: `Token ${process.env.REPLICATE_API_TOKEN ?? ""}` },
      });
      if (!r.ok) throw new Error(`${r.status} ${await r.text()}`);
      const j = (await r.json()) as { username?: string; type?: string };
      return `ok — user ${j.username ?? "?"} (${j.type ?? "?"})`;
    },
  },
  {
    name: "Supabase REST",
    run: async () => {
      const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
      const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
      if (!url || !key) throw new Error("NEXT_PUBLIC_SUPABASE_* missing");
      // `/rest/v1/` root requires the OpenAPI profile; query a known table instead.
      const r = await fetch(`${url}/rest/v1/projects?select=id&limit=1`, {
        headers: { apikey: key, Authorization: `Bearer ${key}` },
      });
      if (!r.ok) throw new Error(`${r.status} ${await r.text()}`);
      return `ok — ${url}`;
    },
  },
  {
    name: "Trigger.dev whoami",
    run: async () => {
      const key = process.env.TRIGGER_SECRET_KEY;
      if (!key) throw new Error("TRIGGER_SECRET_KEY missing");
      const r = await fetch("https://api.trigger.dev/api/v1/whoami", {
        headers: { Authorization: `Bearer ${key}` },
      });
      if (!r.ok) throw new Error(`${r.status} ${await r.text()}`);
      const j = (await r.json()) as { project?: { slug?: string } };
      return `ok — project ${j.project?.slug ?? "(unknown)"}`;
    },
  },
];

async function main() {
  const results = await Promise.allSettled(
    probes.map(async (p) => ({ name: p.name, result: await p.run() })),
  );
  let ok = true;
  for (let i = 0; i < results.length; i++) {
    const r = results[i];
    const name = probes[i].name;
    if (r.status === "fulfilled") {
      console.log(`✓ ${name}: ${r.value.result}`);
    } else {
      ok = false;
      console.error(`✗ ${name}: ${(r.reason as Error).message ?? r.reason}`);
    }
  }
  if (!ok) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
