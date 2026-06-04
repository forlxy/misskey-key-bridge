# Release 0.2.0

## Scope

- Monitor configured Misskey chat room messages from both live streaming and one-shot room timeline scans.
- Match the configured sender and `sk-` content rule without logging full keys.
- Save matched content locally, validate keys through OpenAI-compatible Responses, import valid keys into Meta API, and update configured Codex auth.
- Bound runtime concurrency, stale queued events, duplicate successful key imports, recovery-sensitive cached and coalesced runtime Meta API preflight, idempotent Meta API import retries, startup config validation, token-safe stream status logs, concise fatal CLI errors, probe/import/scan timing, unref'ed cleanup timers, and external request timeouts.

## Verification

- `npm test`: 82 passed, 1 skipped on Windows ACL mode checks.
- `npm run scan -- config.local.json 5`: scanned 5 real room messages in 782ms during the latest real verification, all unmatched, queue dropped=0, Meta API preflight checks=0.
- Real AI Responses check: `https://ai2.hhhl.cc/v1/responses` returned HTTP 200 with model `gpt-5.5`; this probe leg took 2580ms in the latest bridge-managed real verification.
- `npm run import-test -- config.local.json`: stopped at Meta API preflight in 27ms and reported `ECONNREFUSED 127.0.0.1:4000` in structured JSON because the local Meta API service is not listening.
- Current bridge probe passes Misskey identity, room, history, Streaming connection with 1 configured channel subscription, AI Responses, and Codex auth. Meta API is not currently verified because `http://127.0.0.1:4000/api/desktop/health` is not reachable on this machine; the latest local Meta API probe leg failed in 41ms.
- `npm run verify:real -- config.local.json 180000 5` passed against a sibling Meta API downstream-key route process on `127.0.0.1:49100`: probe passed, import-test created the downstream key, Codex auth updated, and scan completed. The latest structured report took 100216ms overall, made the temporary Meta API route healthy in 89294ms, and showed child startup `listen:end` at 59605ms with migration skipped from the cached template. `import-test` itself took 2137ms with 32ms Meta API preflight, 2091ms AI validation, 10ms import, and 4ms Codex auth update.

## Known Operational Notes

- `config.local.json` contains local secrets and is intentionally ignored by git.
- A running Meta API service is required for normal `npm start` imports when using the default local config.
- The probe checks public Meta API health before protected downstream-key routes, so a stopped service is reported separately from an auth or import failure.
- Matching runtime messages also preflight Meta API before validation by default, which avoids spending real AI validation calls when the import target is already known to be unavailable.
- Service mode logs stream connecting, connected, closed, and reconnecting states without printing the access token. Probe mode also reports only the stream host and subscribed channel count.
- `npm run import-test -- config.local.json` is the direct real-import smoke path once Meta API is reachable.
- Full sibling `metapi` runtime startup is still too slow on this machine for routine bridge verification; bridge-managed real verification now loads the real downstream-key route surface instead of the whole dashboard/server route set, and skips repeated migrations when `.real-verify/metapi-empty-template.sqlite` exists.
- This repository has no remote configured yet, so the release tag is local until a private remote is added.
