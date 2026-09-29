# flash

Agent-fed flashcard and quiz app for daily study. Agents (Codex, Claude Code) write cards and study schedules; the app quizzes, tracks spaced repetition, and sends a push notification when each session starts.

Live at https://flash.cypwnrepo.workers.dev. Install it on the iPhone with Share → Add to Home Screen, then open it and tap **Turn on reminders**.

## For agents: sending content

The data contract lives in [`contract/`](contract/CONTRACT.md). In short:

```sh
node contract/validate.mjs bundle.json        # check a bundle
node scripts/push.mjs bundle.json [--dry-run] # validate + import into the live app
node scripts/progress.mjs --deck acct-a200/exam-1 --since 2026-09-29T00:00:00-04:00
```

`push` and `progress` read `FLASH_URL` and `FLASH_TOKEN` from the environment or from `.env.local` (not committed).

## Layout

| Path | What |
|---|---|
| `contract/` | flash/v1 schema, the semantic rules shared by the CLI and server, the spec, and an example |
| `worker/` | Cloudflare Worker (Hono): `/api/v1/*` import, state, reviews, progress, push; a cron every minute sends due session notifications |
| `migrations/` | D1 (SQLite) schema |
| `src/` | React PWA: home schedule, decks, quiz, settings |
| `public/sw.js` | service worker: offline shell and push handling |
| `shared/types.ts` | types used by both sides |

## Development

```sh
npm install
npx wrangler d1 migrations apply flash --local
npm run dev            # Vite + the Worker runtime, with local D1
npm run build          # regenerates the Worker's schema validator, type-checks, builds
```

Secrets for local dev go in `.dev.vars` (`FLASH_TOKEN`, `VAPID_PRIVATE_KEY`). In production they are Worker secrets.

## Deploying

Pushing to `main` deploys through Cloudflare Workers Builds. To deploy by hand, run `npm run deploy`, which builds, applies D1 migrations and deploys. After adding a migration, apply it with `npx wrangler d1 migrations apply flash --remote`.
