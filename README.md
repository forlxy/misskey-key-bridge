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
npm run verify:real -- config.local.json 300000 5
npm run verify:release
npm run verify:release:real -- config.local.json 300000 5
npm run verify:publish
npm run publish:private
```

`probe` checks Misskey identity, configured rooms, recent room history, Streaming subscription, validation, Meta API, and Codex auth. Validation reports include request ids, retry attempts, and durations when the provider returns them, but never print the full key.

`scan` reads recent real room messages through `chat/messages/room-timeline` and sends them through the same matching pipeline used by live events.

`import-test` validates `OPENAI_API_KEY` or `validation.testKey`, imports it into Meta API, and updates Codex auth when configured. It requires the configured Meta API service to be reachable and reports validation request ids for real-provider troubleshooting.

`verify:real` starts a temporary sibling Meta API downstream-key route on a system-assigned loopback port, applies local environment overrides, runs probe/import-test/scan against real Misskey and AI settings, and stops only the child process it started. It keeps the migrated empty SQLite template in `.real-verify/` to avoid repeated migration cost, writes per-run temporary files under ignored `.tmp/real-verify-runs/`, receives the child listen hint over IPC with TCP/file/stdout fallbacks, and overlaps the real scan with probe/import checks where the runner can do so safely.

## Runtime

```powershell
npm start -- config.local.json
```

The service logs connection status and masked key outcomes only. A live stream connection that cannot be constructed, never opens, emits an error without closing, or fails while sending subscriptions or heartbeat pings is closed or retried through the normal reconnect backoff. It does not print full tokens or full API keys.

## Release Gate

Before treating a local version as releasable, run:

```powershell
$env:OPENAI_API_KEY = 'sk-...'
npm run verify:release:real -- config.local.json 300000 5
```

The normal local Meta API at `127.0.0.1:4000` may be stopped; `verify:real` is the bridge-managed real path for that case.

`npm run verify:release` checks script syntax, unit tests, and whitespace in both unstaged and staged diffs. `npm run verify:publish` checks that the current Node runtime satisfies `package.json` engines, the worktree is clean, `package-lock.json` matches `package.json`, `docs/release-X.Y.Z.md` exists and names the same version, HEAD has the matching `vX.Y.Z` tag, and a git push remote is configured. It does not push by itself. `npm run publish:private` runs the publish check, then pushes the current branch and matching version tag to the first configured git push remote.
