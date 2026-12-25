# Global Leaderboard Backend (Cloudflare Worker + D1)

This serverless backend enables persistent, cross-device global rankings for **+4° Rain Rally Night Ride** while keeping zero credentials or secrets inside the static GitHub Pages client.

## Setup Steps

1. Authenticate Wrangler and create a D1 database:
   ```bash
   cd backend
   npx wrangler login
   npx wrangler d1 create rain-rally-db
   ```
2. Copy `wrangler.toml.example` to `wrangler.toml` and insert the printed `database_id`.
3. Apply the schema:
   ```bash
   npx wrangler d1 execute rain-rally-db --remote --file=./schema.sql
   ```
4. Set a cryptographically random signing secret (at least 32 bytes):
   ```bash
   openssl rand -hex 32 | npx wrangler secret put RUN_TOKEN_SECRET
   ```
5. Deploy the Worker:
   ```bash
   npx wrangler deploy
   ```
6. Build/deploy the frontend with the Worker public URL set:
   ```bash
   VITE_LEADERBOARD_API_URL=https://rain-rally-leaderboard-api.<your-subdomain>.workers.dev npm run build
   ```
   (When `VITE_LEADERBOARD_API_URL` is unset or unreachable, the game falls back cleanly to local on-device personal bests and labels them accordingly.)

## Privacy & Security Model
- **Public fields returned by `GET /api/leaderboard`:** `id`, opaque `playerId` hash, sanitized `name`, 2-letter `country`, `mode`, `value`, `date`, `seed`, `carColor`, `topSpeedKmh`.
- **Never stored in leaderboard rows or returned:** email, raw IP addresses, auth tokens, nonces, or device identifiers. Rate limits hash `CF-Connecting-IP` with a daily-rotating salt + `RUN_TOKEN_SECRET`.
- **No JSON import/export or raw database dump routes exist.**
- **Anti-tamper checks:** short-lived HMAC-SHA256 run tokens bound to `mode`, `seed`, and pseudonymous `playerId`; single-use replay nonces; request-size limits; strict schema validation; server wall-clock elapsed check; speed/distance plausibility caps.

## Known Limitation
Because simulation runs inside the browser, client-submitted telemetry is validated for plausibility and token integrity rather than re-simulated server-side. Determined reverse-engineers can still spoof plausible runs within the speed/time bounds unless a deterministic headless server replay engine is added later.
