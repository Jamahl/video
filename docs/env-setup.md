# Env setup checklist (INF-2)

Frozen env contract lives in `.env.example`. Copy to `.env.local` and fill every key. Keys probed below confirm they work before wiring handlers.

## Required keys

| Key | Source | Probe |
|-----|--------|-------|
| `OPENAI_API_KEY` | platform.openai.com → API keys | `curl -sSf https://api.openai.com/v1/models -H "Authorization: Bearer $OPENAI_API_KEY" \| jq -r '.data[0].id'` |
| `REPLICATE_API_TOKEN` | replicate.com/account → API tokens | `curl -sSf https://api.replicate.com/v1/account -H "Authorization: Token $REPLICATE_API_TOKEN" \| jq -r '.username'` |
| `NEXT_PUBLIC_SUPABASE_URL` | supabase.com dashboard → project settings → API | `curl -sSfI "$NEXT_PUBLIC_SUPABASE_URL/rest/v1/" -H "apikey: $NEXT_PUBLIC_SUPABASE_ANON_KEY" \| head -n 1` |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | same | covered by probe above |
| `SUPABASE_SERVICE_ROLE_KEY` | same (scroll to "service_role secret") | `curl -sSf "$NEXT_PUBLIC_SUPABASE_URL/rest/v1/projects?select=id&limit=1" -H "apikey: $SUPABASE_SERVICE_ROLE_KEY" -H "Authorization: Bearer $SUPABASE_SERVICE_ROLE_KEY"` |
| `TRIGGER_SECRET_KEY` | trigger.dev → project → API keys (dev secret key, `tr_dev_...`) | `pnpm dlx trigger.dev@latest whoami` |
| `TRIGGER_PROJECT_ID` | trigger.dev → project settings → reference (`proj_...`) | covered by whoami |

## Optional

- `SENTRY_DSN` — Sentry project DSN. `lib/log.ts` is no-op when unset.
- `RUN_LIVE=1` — unlocks live-API integration tests (they are skipped by default in CI).

## Smoke verification

Once `.env.local` is populated:

```
pnpm smoke:clients
```

This calls one trivial op per provider (OpenAI models list, Replicate account, Supabase REST `/`, Trigger.dev whoami) and exits 0 on success.

## What we changed vs PRD Appendix D

- `SUPABASE_URL` → `NEXT_PUBLIC_SUPABASE_URL` and `SUPABASE_ANON_KEY` → `NEXT_PUBLIC_SUPABASE_ANON_KEY`. Next.js requires the `NEXT_PUBLIC_` prefix for any value reachable from browser code (we need it for Realtime subscriptions).
- Added optional `SENTRY_DSN`, KARD feature flags, and `RUN_LIVE` gate.

Nothing else shifts the PRD contract.
