# Misskey Key Bridge

Lightweight local service for watching configured Misskey chat events, extracting matching API keys, validating them through an OpenAI-compatible provider, importing valid keys into Meta API, and optionally updating local Codex auth.

This repository is a Node.js CLI/service project. It has no browser UI, so frontend UI automation is not part of this codebase.

## Requirements

- Node.js 22 or newer.
- A Misskey user token that can access the configured room and stream.
- A Meta API management token.
- An OpenAI-compatible validation provider. The default endpoint is Responses.
- For full local real verification, a sibling `../metapi` repository that has already been built.

## Configuration

Copy `config.example.json` to `config.local.json` and fill local secrets there. `config.local.json` is ignored by git.

Common environment overrides:

```powershell
$env:OPENAI_API_KEY = 'sk-...'
$env:MISSKEY_BASE_URL = 'https://misskey.example'
$env:MISSKEY_TOKEN = '...'
$env:METAPI_BASE_URL = 'http://127.0.0.1:4000'
$env:METAPI_TOKEN = '...'
$env:VALIDATION_BASE_URL = 'https://ai2.hhhl.cc/v1'
$env:VALIDATION_MODEL = 'gpt-5.5'
$env:VALIDATION_ENDPOINT = 'responses'
$env:VALIDATION_RETRIES = '1'
$env:VALIDATION_RETRY_MS = '500'
```

Meta API probe tuning can also be overridden for local verification or slow startup:

```powershell
$env:METAPI_PROBE_TIMEOUT_MS = '3000'
$env:METAPI_PROBE_RETRIES = '12'
$env:METAPI_PROBE_RETRY_MS = '1000'
```

## Commands

```powershell
npm test
npm run probe -- config.local.json
npm run scan -- config.local.json 5
npm run import-test -- config.local.json
npm run verify:scan-handoff -- config.local.json 100
npm run verify:scan-handoff:wait -- config.local.json 100 300000 10000
npm run verify:release-status -- config.local.json 100
npm run verify:real -- config.local.json 300000 5
npm run verify:release
npm run verify:release:real -- config.local.json 300000 5
npm run verify:publish
npm run publish:private
```

`probe` checks Misskey identity, configured rooms, recent room history, Streaming subscription, validation, Meta API, and Codex auth. Validation reports include request ids, retry attempts, and durations when the provider returns them, but never print the full key.

`scan` reads recent real room messages through `chat/messages/room-timeline` and sends them through the same matching pipeline used by live events.

`import-test` validates `validation.testKey`, `OPENAI_API_KEY`, or the active Codex `config.toml`/`auth.json` credential, imports it into Meta API, and updates Codex auth when configured. It requires the configured Meta API service to be reachable and reports validation request ids for real-provider troubleshooting.

`probe`, `scan`, and `import-test` remove an inherited `NODE_TLS_REJECT_UNAUTHORIZED=0` setting before making real network requests and include `environment.tlsVerificationDisabledEnvRemoved` in their JSON reports.

`verify:scan-handoff` reads recent configured-room history and reports, without printing message content or raw ids, whether the current sender/content/room rules have a key-like scan input ready for strict real verification. It caps the per-room history limit at 100, reads multiple configured rooms concurrently using the history concurrency setting, and overlaps room history, current-token sender-rule identity, and validation-credential safety checks. It reports both the requested and effective limits, includes a structured `failure` code, next action, and token-safe action list when the input is not ready, and reports sender-rule counts, phase timings, room-level timing, and total timing without printing the user's raw id, username, acct, raw room id, or message id. With `verification.scanHandoffProbeKey` configured, it requires that public marker to appear under the current rules. It removes an inherited `NODE_TLS_REJECT_UNAUTHORIZED=0` setting before making real network requests and reports that as a boolean. `verify:scan-handoff:wait` repeats the same token-safe check until `readyForStrictScan=true` or the timeout expires, then prints only the final report plus a wait summary with the final failure code and next action. These are blocker diagnostics, not replacements for `verify:release:real`.

`verify:release-status` runs the non-real release gate, the token-safe scan handoff input check, and the publish gate, then prints one JSON report with the current blocker and next release action. It does not tag, push, deploy, or replace `verify:release:real`.

`verify:real` starts a temporary sibling Meta API downstream-key route on a system-assigned loopback port, applies local environment overrides, runs probe/import-test/scan against real Misskey and AI settings, and stops only the child process it started. Real validation uses `validation.testKey` from `config.local.json`, `OPENAI_API_KEY` from the environment, or the active Codex `config.toml`/`auth.json` when the provider uses the Responses protocol. It keeps the migrated empty SQLite template in `.real-verify/` to avoid repeated migration cost, writes per-run temporary files under ignored `.tmp/real-verify-runs/`, receives the child listen hint over IPC with TCP/file/stdout fallbacks, starts health before the real downstream route finishes registering, and gates import/scan writes on a separate route-ready signal.

For scan-path handoff verification without posting a real API key into Misskey history, set `verification.scanHandoffProbeKey` to a short public marker that matches `key.extractRegex`, such as `sk-brv-safe`, then send a configured-room message that otherwise matches the normal sender/content rules and contains that marker. `npm run verify:scan-handoff -- config.local.json 100` can confirm whether recent history contains that safe input before running the heavier real gate. During the default in-process `verify:real` mode, only that public marker is mapped to the local validation credential. Normal service mode and `--subprocess-checks` do not enable this mapping.

## Runtime

```powershell
npm start -- config.local.json
```

The service logs connection status and masked key outcomes only. A live stream connection that cannot be constructed, never opens, emits an error without closing, or fails while sending subscriptions or heartbeat pings is closed or retried through the normal reconnect backoff. It does not print full tokens or full API keys.

## Release Gate

Before treating a local version as releasable, provide `validation.testKey` in `config.local.json`, `OPENAI_API_KEY` in the environment, or an active Codex `config.toml`/`auth.json` Responses provider. Then run:

```powershell
# Or set validation.testKey in config.local.json.
$env:OPENAI_API_KEY = 'sk-...'
npm run verify:release:real -- config.local.json 300000 5
```

`verify:release:real` runs the normal release checks first, then runs the token-safe scan handoff check with the same scan limit before starting real verification. After that precheck succeeds, it runs three consecutive bridge-managed real verification passes by default inside one temporary Meta API child, so the expensive sibling route startup is not repeated for every pass. Each pass requires the real scan to read the requested number of messages, avoid `scan_error`, and observe at least one imported handoff from the Misskey scan path: either a matched real key, or a matched public probe that the bridge-managed verification runner maps to the local validation credential. A scan with only unmatched messages is reported as missing handoff evidence, not as a release pass. Use `verification.scanHandoffProbeKey` for this gate when posting a real key into Misskey history would expose a secret.

The normal local Meta API at `127.0.0.1:4000` may be stopped; `verify:real` is the bridge-managed real path for that case.

`npm run verify:release` checks script syntax, unit tests, and whitespace in both unstaged and staged diffs. `npm run verify:publish` checks that the current Node runtime satisfies `package.json` engines, the worktree is clean, `package-lock.json` matches `package.json`, `docs/release-X.Y.Z.md` exists and names the same version, HEAD has the matching `vX.Y.Z` tag, and a git push remote is configured. It does not push by itself. `npm run publish:private` runs the publish check, then pushes the current branch and matching version tag to the first configured git push remote.
