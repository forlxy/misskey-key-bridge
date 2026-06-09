# Release 0.2.0

Superseded locally by `docs/release-0.3.0.md`. The `v0.2.0` tag is kept as historical release evidence.

## Scope

- Monitor configured Misskey chat room messages from both live streaming and one-shot room timeline scans.
- Match the configured sender and `sk-` content rule without logging full keys.
- Save matched content locally, validate keys through OpenAI-compatible Responses, import valid keys into Meta API, and update configured Codex auth.
- Bound runtime concurrency, stale queued events, duplicate successful key imports, recovery-sensitive cached and coalesced runtime Meta API preflight, idempotent Meta API import retries, startup config validation, pre-child real verification config validation in both in-process and subprocess check modes, token-safe stream status logs, concurrent Misskey probe sub-checks, overlapped real verification startup checks, same-run validation reuse in real verification, protected Meta API probe retries, concise fatal CLI errors, probe/import/scan timing, unref'ed cleanup timers, and external request timeouts.

## Verification

These are historical 0.2.0 verification results. They must not be treated as current checkout evidence after later edits.

- `npm test`: 87 passed, 1 skipped on Windows ACL mode checks.
- `npm run scan -- config.local.json 5`: scanned 5 real room messages in 735ms during the historical real verification, all unmatched, queue dropped=0, Meta API preflight checks=1, cache hits=1.
- Historical real AI Responses check: `https://ai2.hhhl.cc/v1/responses` returned HTTP 200 with model `gpt-5.5`; this probe leg took 1679ms in that bridge-managed real verification.
- `npm run import-test -- config.local.json`: stopped at Meta API preflight in 27ms and reported `ECONNREFUSED 127.0.0.1:4000` in structured JSON because the local Meta API service is not listening.
- At this historical 0.2.0 snapshot, the bridge probe passed Misskey identity, room, history, Streaming connection with 1 configured channel subscription, AI Responses, and Codex auth. Meta API was not verified on the normal local service because `http://127.0.0.1:4000/api/desktop/health` was not reachable on that machine; the local Meta API probe leg failed in 41ms.
- `npm run verify:release:real -- config.local.json 180000 5` passed the historical release gate used at that snapshot: script syntax, 87 passed / 1 skipped unit tests, bridge-managed real verification, and `git diff --check`. The real verification completed in 90743ms, made the temporary Meta API route healthy through HTTP polling in 71188ms, and overlapped independent checks while Meta API booted. The historical child startup `listen:end` was 45282ms with migration skipped from the cached template, and the report kept that listen hint separate from final HTTP health readiness. The probe leg started from the `stdout-listen` hint, checked the protected downstream-key list with `downstreamAttempts=2`, and finished successfully before the immediate import-test reused the same preflight cache. `import-test` itself took 18ms internally with 0ms Meta API preflight from the shared cache, 0ms reused AI validation, 15ms import, and 3ms Codex auth update.

## Known Operational Notes

- `config.local.json` contains local secrets and is intentionally ignored by git.
- A running Meta API service is required for normal `npm start` imports when using the default local config.
- The probe checks public Meta API health before protected downstream-key routes, and protected route probes can retry transient 408/429/5xx or request failures. A stopped service is still reported separately from an auth or import failure.
- Matching runtime messages also preflight Meta API before validation by default, which avoids spending real AI validation calls when the import target is already known to be unavailable.
- Service mode logs stream connecting, connected, closed, and reconnecting states without printing the access token. Probe mode also reports only the stream host and subscribed channel count.
- `npm run import-test -- config.local.json` is the direct real-import smoke path once Meta API is reachable.
- Full sibling `metapi` runtime startup is still too slow on this machine for routine bridge verification; bridge-managed real verification now validates bridge config before starting the child process in both in-process and subprocess check modes, loads the real downstream-key route surface instead of the whole dashboard/server route set, skips repeated migrations when `.real-verify/metapi-empty-template.sqlite` exists, records the child `listen:end` hint when available, can begin protected-route checks from that hint, still waits for HTTP health for final readiness evidence, and reuses one Meta API preflight cache across probe/import/scan.
- At this historical 0.2.0 snapshot, this repository had no remote configured. Current push/deployment status must be checked from the current checkout.
