# Release 0.3.0

## Scope

- Monitor configured Misskey chat room messages from both live streaming and one-shot room timeline scans.
- Match the configured sender and `sk-` content rule without logging full keys.
- Save matched content locally, validate keys through OpenAI-compatible Responses, import valid keys into Meta API, and update configured Codex auth.
- Bound runtime concurrency, stale queued events, duplicate successful key imports, recovery-sensitive cached and coalesced runtime Meta API preflight, idempotent Meta API import retries, startup config validation, pre-child real verification config validation in both in-process and subprocess check modes, token-safe stream status logs, current-socket guarded stream callbacks, reusable stream instance restarts, current stream replacement cleanup, concurrent Misskey probe sub-checks, overlapped real verification startup checks and scan/probe/import checks, same-run validation reuse in real verification, validation request-id reporting and transient retry attempts, protected Meta API probe retries, lightweight bridge-managed Meta API HTTP adapter, concise fatal CLI errors, probe/import/scan timing, release gate automation, unref'ed cleanup timers, and external request timeouts.

## Verification

- These are historical 0.3.0 verification results. They must not be treated as current checkout evidence after later edits.
- Historical `npm run verify:release:real -- config.local.json 300000 5` passed the release gate: release, real verification, publish script syntax, 120 passed / 1 skipped unit tests, bridge-managed real verification, and `git diff --check`.
- Historical `npm run verify:release` passed with 120 passed / 1 skipped unit tests after private publish command coverage was added.
- After the stream lifecycle hardening, `npm test` passed with 91 passed / 1 skipped unit tests. Stream lifecycle tests cover stop/start reuse, stop-time socket detachment, and stale socket close events.
- The historical real verification completed in 67757ms, made the temporary Meta API route healthy through HTTP polling in 57761ms, and overlapped independent checks while Meta API booted.
- The historical child startup reached `ipc-listen` at 57659ms with migration skipped from the cached template; health polling then reported `listenHintLagMs=97`, `healthGapAfterListenMs=102`, and `healthPollDelayMs=50`.
- The probe leg started non-Meta checks before Meta API readiness, then checked the protected downstream-key list with `downstreamAttempts=1`, `metapiGateWaitMs=57704`, and `downstreamProbeMs=4495`.
- Real AI Responses validation returned HTTP 200 through `https://ai2.hhhl.cc/v1/responses` with model `gpt-5.5` in 2490ms, `validationAttempts=1`, and reported a response id.
- The historical bridge-managed Meta API probe reported `readinessElapsedMs=57659`, so the slow leg at that snapshot was the sibling downstream route import rather than Fastify startup or AI validation.
- The historical Meta API startup stages reported the lightweight HTTP adapter created at 1ms and the downstream route import ending at 57648ms.
- The historical bridge-managed scan read 5 real room messages in 780ms actual scan time, all unmatched, queue dropped=0, Meta API preflight checks=1, cache hits=1, and `overlappedProbeImport=true`; its 62289ms reported duration was the overlapped verification window.
- `import-test` itself took 87ms internally with 0ms Meta API preflight from the shared cache, 0ms reused AI validation, 84ms import, and 3ms Codex auth update.

## Known Operational Notes

- `config.local.json` contains local secrets and is intentionally ignored by git.
- A running Meta API service is required for normal `npm start` imports when using the default local config.
- The bridge-managed real verification path is the preferred local release gate when the normal local Meta API at `127.0.0.1:4000` is not listening.
- Full sibling `metapi` downstream route import is still the dominant cost on this machine and has shown enough cold-start variance that the documented real verification timeout is 300000ms. The bridge runner narrows the route surface, uses a lightweight Node HTTP adapter instead of Fastify for the temporary downstream-key service, skips repeated migrations when `.real-verify/metapi-empty-template.sqlite` exists, records the child `listen:end` hint, can begin protected-route checks from that hint, still waits for HTTP health for final readiness evidence, and reuses one Meta API preflight cache across probe/import/scan.
- At this historical 0.3.0 snapshot, this repository had no git push remote configured. Current push/deployment status must be checked from the current checkout.
- Bridge-managed real verification overlaps in-process checks while Meta API is booting when the reusable empty schema template already exists; on a cold cache it first copies the healthy empty database before running import-test, so the cache cannot inherit a real imported key. The Meta API probe result reports child-side readiness elapsed time, bridge-side readiness wait time, and protected downstream probe time separately.
- Bridge-managed real verification now polls Meta API health more tightly after the child emits `listen:end`, and reports `healthGapAfterListenMs` plus `healthPollDelayMs` so post-listen readiness lag is visible.
- Bridge-managed real verification now captures the child listen hint over IPC, with TCP port readiness, a temporary readiness file, and stdout as fallbacks, so delayed stdout delivery does not unnecessarily delay protected-route checks.
- Bridge-managed real verification now reports parent-side listen hint receipt and lag timings when the hint source can measure child-side timing, so child process startup delay is separated from child-internal route startup.
- Bridge-managed real verification now serves the temporary downstream-key route through a small Node HTTP adapter, so the real route and persistence layer are still exercised without paying Fastify startup cost in the bridge-managed release gate.
- Bridge-managed real verification now asks the OS for a temporary loopback port instead of retrying a fixed range, polls health every 50ms after a listen hint, and reports the scan's actual completion time separately from the overlapped verification window.
- Bridge-managed real verification now uses one child-spawn timing baseline for health and listen hints, and cold-cache in-process checks can start non-Meta work early while Meta API downstream checks wait for the safe template-copy point with `metapiGateWaitMs` attribution.
- Bridge-managed real verification now starts the real room scan in parallel with probe/import checks in both in-process and subprocess modes; in-process mode still keeps the shared Meta API preflight and key dedupe state.
- Bridge-managed real verification writes per-run temporary files under ignored `.tmp/real-verify-runs/`, reducing dependence on system TEMP free space while keeping real imported key data in a temporary data directory that is removed after the run.
- Validation reports now include a bridge-generated client request id, provider request id when returned, response id when returned, and validation duration for real AI troubleshooting without printing full keys.
- Validation can now retry transient network, timeout, 408, 429, and 5xx failures through `validation.retries` / `validation.retryMs`; bridge-managed real verification defaults to one retry for the local release gate.
- Bridge-managed real verification can recover a timed-out probe validation from the same-run import-test validation when the import-test successfully validates and imports the same configured key.
- Bridge-managed real verification at this historical snapshot failed the release gate when the real scan returned fewer than the requested messages or any `scan_error`; current checkout rules may require stronger scan-path handoff evidence.
- Live Misskey Streaming now has a configurable connect timeout and active recovery for constructor failures, socket error events, failed channel subscriptions, failed heartbeat sends, and reconnect callback failures, so runtime recovery does not depend on a later close event.
- `npm run verify:publish` also checks that the package lock root version matches `package.json`, so a version bump cannot be tagged with stale lockfile metadata.
- `npm run verify:publish` checks that `docs/release-0.3.0.md` exists and names `Release 0.3.0` before push, so a version tag is not published with missing or stale release notes.
- `npm run verify:publish` checks that the current Node runtime satisfies `package.json` engines before push, so publication cannot accidentally run under an unsupported Node major version.
- `npm run verify:publish` checks that the expected `v0.3.0` tag points at HEAD even when additional tags also point at the same commit.
- `npm run publish:private` runs the publish gate, then pushes the current branch and matching `v0.3.0` tag to the configured private git push remote.
- `npm run verify:publish` reports a failed `git status` command explicitly, so publication is blocked when repository state cannot be inspected.
- `npm run verify:publish` reports a failed `git remote -v` command explicitly, so a broken git checkout is not mistaken for a checkout that only needs a remote URL.
- `npm run verify:publish` requires a push remote, not just a local tag and clean tree; without one it reports the `git remote add origin <url>` setup action.
- `npm run verify:release` runs unit tests with an ignored project-local `.tmp/release-check` temp directory, so low system TEMP space does not decide the release gate.
- `npm run verify:release` checks whitespace in both unstaged and staged diffs, so staged release fixes cannot bypass `git diff --check`.
