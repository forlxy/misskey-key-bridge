# Project Goal

## Purpose

Misskey Key Bridge is a lightweight local Node.js CLI/service that watches configured Misskey chat events, extracts matching API keys, validates them through an OpenAI-compatible provider, imports valid keys into Meta API, and optionally updates local Codex auth. The service should make the real key handoff workflow observable and testable without exposing secrets.

## Background

This baseline is derived from `README.md`, `docs/prd.md`, `docs/architecture.md`, `package.json`, and `AGENTS.md`. The project is currently a Node.js 22+ command line service with no browser UI.

## Boundaries And Non-Goals

- Keep the service lightweight. Do not add runtime dependencies unless standard Node.js APIs cannot reasonably do the job.
- Keep secrets out of committed config. Use environment variables or gitignored local JSON files.
- Core behavior must be testable without a live Misskey server or a live AI API provider.
- Listener, matching, persistence, validation, Meta API update, and Codex auth update logic must remain separate modules.
- A browser UI and Chrome extension are not part of the current product.
- The project should not reverse-engineer every Misskey fork. Event names and payload paths should stay configurable.
- Do not log full tokens, full API keys, or committed secrets.

## Concrete Functionality

- Read config from JSON plus environment overrides.
- Connect to the Misskey Streaming API with a user token and subscribe to configurable channels.
- Reconnect after transient stream failures, including constructor failures, socket errors, subscription send failures, heartbeat failures, and sockets that never open.
- Scan recent room timeline messages through the same matching and downstream pipeline as live stream events.
- Normalize unknown Misskey payloads into sender, room, and content fields using configurable paths.
- Match exact sender identity by id, username, or host-qualified acct.
- Match room id when room ids are present.
- Match message content by prefix and/or regular expression.
- Save matched content to a configured file in overwrite or append mode, preserving matched content even when duplicate keys skip downstream work.
- Extract candidate API keys with a configurable regular expression.
- Validate keys through an OpenAI-compatible `POST /v1/responses` request by default, with a configurable legacy `POST /v1/chat/completions` mode.
- For real verification and import-test, resolve validation credentials from `validation.testKey`, `OPENAI_API_KEY`, or the active Codex `config.toml`/`auth.json` Responses provider without printing raw keys.
- Accept root provider base URLs and base URLs that already end in `/v1`.
- Import validated keys into Meta API through an idempotent import endpoint.
- Support metadata sent to Meta API, including name, groupName, tags, supported models, and enabled state.
- Bound external request timeouts so Misskey, validation, and Meta API calls cannot hang indefinitely.
- Optionally update the configured local Codex `auth.json` atomically while preserving unrelated auth fields.
- Coalesce or skip repeated successful key imports during the configured TTL so repeated key messages do not create unbounded external requests.
- Provide token-safe reports for probe, scan, scan-handoff input checks, import-test, real verification, release checks, publish checks, and normal runtime logs.
- Support a real-verification-only public scan handoff probe so the Misskey scan path can be verified without posting a real API key into Misskey history. Normal service mode must continue to process actual extracted keys without this probe mapping.

## Usage And Commands

- `npm start -- config.local.json` starts the runtime service.
- `npm run probe -- config.local.json` checks Misskey identity, room access, history, stream subscription, validation, Meta API, and Codex auth configuration.
- `npm run scan -- config.local.json 5` scans recent real room messages and reports status counts without logging message contents.
- `npm run import-test -- config.local.json` validates a configured test key, `OPENAI_API_KEY`, or active Codex validation credential, imports it into Meta API, and updates Codex auth when configured.
- `npm run verify:scan-handoff -- config.local.json 100` checks whether recent configured-room history contains a current-rule matched key-like input, or the configured public scan handoff probe, without logging message contents, raw ids, tokens, or keys; it caps the per-room history limit at 100, reports both requested and effective limits, and includes a structured failure code and next action when the input is not ready.
- `npm run verify:scan-handoff:wait -- config.local.json 100 300000 10000` repeats the same token-safe scan handoff check until `readyForStrictScan=true` or the timeout expires, without changing the readiness criteria or replacing strict real verification.
- `npm run verify:real -- config.local.json 300000 5` runs bridge-managed real verification with a temporary sibling Meta API route when a configured `validation.testKey`, `OPENAI_API_KEY`, or active Codex validation credential and `../metapi` are available.
- `npm run verify:release` checks script syntax, unit tests, and whitespace in staged and unstaged diffs.
- `npm run verify:release:real -- config.local.json 300000 5` runs release checks, then checks scan-handoff readiness with the same scan limit before running three consecutive bridge-managed real verification passes.
- `npm run verify:publish` checks runtime version, clean worktree, lockfile consistency, release docs, version tag, and push remote.
- `npm run publish:private` runs the publish check and then pushes the current branch and matching version tag to the first configured push remote.

## Interaction Requirements

- Commands must report enough structured status to diagnose which stage succeeded, failed, timed out, retried, or was skipped.
- Success must not be silent when work was expected. Probe, scan, import-test, real verification, release, and publish checks must produce observable output.
- Failures must be explicit and must use nonzero exits for failed command-line checks.
- Reports may include masked keys, request ids, durations, retry counts, queue stats, and stage names, but must not include full tokens or full API keys.
- Short-lived commands must not be kept alive only by cleanup timers.
- Runtime and verification code may stop only processes it starts and can identify.
- Real-network verification and diagnostics must not inherit disabled TLS verification from `NODE_TLS_REJECT_UNAUTHORIZED=0`.

## UI Requirements

There is no browser or graphical UI in this project. User interaction is through CLI commands, config files, environment variables, logs, and JSON reports.

## Testing Requirements

- `npm test` must cover core behavior without live external services.
- Unit tests must cover matching, saving, extraction, validation, Meta API import behavior, streaming event routing, config validation, queue behavior, duplicate key handling, Codex auth updates, real-probe behavior, and real-verification runner behavior.
- Meta API route behavior expected by the bridge must be covered through tests or realistic verification, including create, update, duplicate, and invalid payload cases.
- Real local verification must include configured Misskey access and AI provider access when secrets are available.
- Real local verification should include a temporary Meta API instance when the normal local service is not already running.
- Release validation must include `npm run verify:release`. Use `npm run verify:scan-handoff -- config.local.json 100` as a token-safe blocker diagnostic when the strict real gate lacks scan-path input; use `npm run verify:scan-handoff:wait -- config.local.json 100 300000 10000` when waiting for the same real input to appear. Use `npm run verify:release:real -- config.local.json 300000 5` before treating a local version as releasable when a configured `validation.testKey`, `OPENAI_API_KEY`, or active Codex validation credential and `../metapi` are available; after release checks, that real gate must fail fast when scan-handoff readiness is missing, and must not pass on an all-unmatched scan because the scanned Misskey path must prove at least one imported handoff. That handoff can be a matched real key, or a matched public scan handoff probe that maps only inside the bridge-managed verification runner when posting a real key into Misskey history would expose a secret.

## Acceptance Criteria

- A user can configure Misskey host, token, channels, event names, sender rules, content prefix or regex, output file, validation base URL, validation mode, Meta API URL, and Meta API token.
- A matching incoming message produces a saved file.
- A matching message containing a valid API key triggers Meta API import.
- A matching valid key updates the configured local Codex auth file when Codex auth is configured.
- Duplicate imports update the existing Meta API downstream key instead of failing.
- Repeated key messages do not create unbounded duplicate validation or import requests.
- A one-shot scan can read recent configured-room history and report status counts without logging message contents.
- Runtime and verification failures are visible through status, logs, JSON reports, or nonzero exits.
- Local non-real verification passes with `npm test` and `npm run verify:release`.
- Real verification is documented and can run with configured local secrets and the sibling Meta API repository.

## Development Before Rules

- Read this document before code, test, workflow, or durable documentation changes.
- If a new request conflicts with this document, update the document first or ask the user for the missing decision before coding.
- Do not turn current defects, temporary mocks, or abandoned code paths into target requirements.
- Preserve unrelated user changes.
- Keep listener, matching, persistence, validation, Meta API update, and Codex auth behavior separately testable.

## Development After Rules

- Review the relevant diff against the user request and this goal document.
- Verify each affected acceptance criterion with tests, command output, or direct review evidence.
- Do not treat passing tests alone as proof that the goal still matches the implementation.
- Fix real deviations before reporting completion.
- State what changed, what was verified, what was not verified, and any remaining risk.

## Open Questions

- Full real verification depends on local secrets and a sibling `../metapi` repository, so it may not be runnable in every agent session.
- This checkout has a git push remote on `dev-211`, and a current read-only SSH check confirmed the bare git repository exists there. No matching `misskey-key-bridge` deployment directory or container was found, so the NAS/server deployment target remains unconfirmed. Treat private git publication and server deployment as separate gates until an approved deployment path is documented.
