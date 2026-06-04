# Release 0.2.0

## Scope

- Monitor configured Misskey chat room messages from both live streaming and one-shot room timeline scans.
- Match the configured sender and `sk-` content rule without logging full keys.
- Save matched content locally, validate keys through OpenAI-compatible Responses, import valid keys into Meta API, and update configured Codex auth.
- Bound runtime concurrency, stale queued events, duplicate successful key imports, recovery-sensitive cached and coalesced runtime Meta API preflight, idempotent Meta API import retries, startup config validation, pre-child real verification config validation in both in-process and subprocess check modes, token-safe stream status logs, concurrent Misskey probe sub-checks, overlapped real verification startup checks, same-run validation reuse in real verification, protected Meta API probe retries, concise fatal CLI errors, probe/import/scan timing, unref'ed cleanup timers, and external request timeouts.

## Verification

- `npm test`: 86 passed, 1 skipped on Windows ACL mode checks.
- `npm run scan -- config.local.json 5`: scanned 5 real room messages in 742ms during the latest real verification, all unmatched, queue dropped=0, Meta API preflight checks=1, cache hits=1.
- Real AI Responses check: `https://ai2.hhhl.cc/v1/responses` returned HTTP 200 with model `gpt-5.5`; this probe leg took 1982ms in the latest bridge-managed real verification.
- `npm run import-test -- config.local.json`: stopped at Meta API preflight in 27ms and reported `ECONNREFUSED 127.0.0.1:4000` in structured JSON because the local Meta API service is not listening.
- Current bridge probe passes Misskey identity, room, history, Streaming connection with 1 configured channel subscription, AI Responses, and Codex auth. Meta API is not currently verified because `http://127.0.0.1:4000/api/desktop/health` is not reachable on this machine; the latest local Meta API probe leg failed in 41ms.
- `npm run verify:real -- config.local.json 180000 5` passed in in-process check mode against a sibling Meta API downstream-key route process on `127.0.0.1:49100`: probe passed, import-test created the downstream key, Codex auth updated, and scan completed. Recent structured reports vary with sibling Meta API cold-start cost; the latest completed in 145300ms, made the temporary Meta API route healthy through HTTP polling in 135777ms, and overlapped independent checks while Meta API booted. The latest child startup `listen:end` was 75387ms with migration skipped from the cached template, and the report kept that listen hint separate from final HTTP health readiness. The probe leg started from the `stdout-listen` hint, checked the protected downstream-key list with `downstreamAttempts=1`, and finished successfully before the immediate import-test reused the same preflight cache. `import-test` itself took 16ms internally with 0ms Meta API preflight from the shared cache, 0ms reused AI validation, 11ms import, and 5ms Codex auth update.

## Known Operational Notes

- `config.local.json` contains local secrets and is intentionally ignored by git.
- A running Meta API service is required for normal `npm start` imports when using the default local config.
- The probe checks public Meta API health before protected downstream-key routes, and protected route probes can retry transient 408/429/5xx or request failures. A stopped service is still reported separately from an auth or import failure.
- Matching runtime messages also preflight Meta API before validation by default, which avoids spending real AI validation calls when the import target is already known to be unavailable.
- Service mode logs stream connecting, connected, closed, and reconnecting states without printing the access token. Probe mode also reports only the stream host and subscribed channel count.
- `npm run import-test -- config.local.json` is the direct real-import smoke path once Meta API is reachable.
- Full sibling `metapi` runtime startup is still too slow on this machine for routine bridge verification; bridge-managed real verification now validates bridge config before starting the child process in both in-process and subprocess check modes, loads the real downstream-key route surface instead of the whole dashboard/server route set, skips repeated migrations when `.real-verify/metapi-empty-template.sqlite` exists, records the child `listen:end` hint when available, can begin protected-route checks from that hint, still waits for HTTP health for final readiness evidence, and reuses one Meta API preflight cache across probe/import/scan.
- This repository has no remote configured yet, so the release tag is local until a private remote is added.
