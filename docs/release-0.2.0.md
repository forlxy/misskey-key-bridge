# Release 0.2.0

## Scope

- Monitor configured Misskey chat room messages from both live streaming and one-shot room timeline scans.
- Match the configured sender and `sk-` content rule without logging full keys.
- Save matched content locally, validate keys through OpenAI-compatible Responses, import valid keys into Meta API, and update configured Codex auth.
- Bound runtime concurrency, stale queued events, duplicate successful key imports, recovery-sensitive cached and coalesced runtime Meta API preflight, idempotent Meta API import retries, startup config validation, token-safe stream status logs, concise fatal CLI errors, probe/import/scan timing, unref'ed cleanup timers, and external request timeouts.

## Verification

- `npm test`: 82 passed, 1 skipped on Windows ACL mode checks.
- `npm run scan -- config.local.json 5`: scanned 5 real room messages in 787ms, all unmatched, queue dropped=0, Meta API preflight checks=0.
- Real AI Responses check: `https://ai2.hhhl.cc/v1/responses` returned HTTP 200 with model `gpt-5.5`; this probe leg took 2060ms in the latest local run.
- `npm run import-test -- config.local.json`: stopped at Meta API preflight in 27ms and reported `ECONNREFUSED 127.0.0.1:4000` in structured JSON because the local Meta API service is not listening.
- Current bridge probe passes Misskey identity, room, history, Streaming connection with 1 configured channel subscription, AI Responses, and Codex auth. Meta API is not currently verified because `http://127.0.0.1:4000/api/desktop/health` is not reachable on this machine; the latest local Meta API probe leg failed in 41ms.
- `npm run verify:real -- config.local.json 240000 5` now starts the sibling Meta API build on a temporary loopback port and runs the bridge against it. On this machine, the sibling server still did not become healthy within 240000ms; the latest log reached `register-api-routes:start` after `create-fastify:end +50140ms`, then timed out before `/api/desktop/health` was available.

## Known Operational Notes

- `config.local.json` contains local secrets and is intentionally ignored by git.
- A running Meta API service is required for normal `npm start` imports when using the default local config.
- The probe checks public Meta API health before protected downstream-key routes, so a stopped service is reported separately from an auth or import failure.
- Matching runtime messages also preflight Meta API before validation by default, which avoids spending real AI validation calls when the import target is already known to be unavailable.
- Service mode logs stream connecting, connected, closed, and reconnecting states without printing the access token. Probe mode also reports only the stream host and subscribed channel count.
- `npm run import-test -- config.local.json` is the direct real-import smoke path once Meta API is reachable.
- A sibling `metapi` runtime attempt on a temporary port did not become healthy in the latest local run. Earlier logs stopped at `runtime-db-bootstrap:start`; the newest bridge-managed real verification got further but still timed out during API route registration, so the remaining blocker is outside the bridge process.
- This repository has no remote configured yet, so the release tag is local until a private remote is added.
