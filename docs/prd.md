# Misskey Key Bridge PRD

## Goal

Build a lightweight local automation service that monitors Misskey group-like chat events, extracts API keys from matched messages, saves the matched content to a file, validates the key against a known AI-compatible Base URL, and imports the valid key into Meta API.

## Requirements

1. Message monitoring:
   - Connect to Misskey Streaming API with a user token.
   - Subscribe to configurable channels. Default channel is `main`, because Misskey exposes real-time events through `/streaming`.
   - Support a one-shot room timeline scan for recent real messages so local verification is not limited to waiting for a live event.
   - Accept configurable event names so different Misskey versions or plugins can map group/chat events without code changes.
   - Reconnect after transient connection failures.

2. Matching:
   - Match sender by exact user id, username, or host-qualified acct.
   - Match the configured chat room id when room ids are present in the event payload.
   - Match message content by prefix and/or regular expression.
   - Treat unmatched messages as no-op.

3. Saving:
   - Save matched content to a configured file.
   - Support `overwrite` and `append` modes.
   - Append mode writes one line per match.
   - Preserve matched content even when a duplicate key skips repeated downstream updates.

4. API key validation:
   - Extract a key from matched content by configurable regular expression.
   - Validate it against a known Base URL with an OpenAI-compatible `POST /v1/responses` request by default.
   - For real verification, resolve the validation credential from `validation.testKey`, `OPENAI_API_KEY`, or the active Codex `config.toml`/`auth.json` Responses provider.
   - Accept either root Base URLs or Base URLs that already end in `/v1`.
   - Keep a configurable legacy `POST /v1/chat/completions` mode for providers that do not support Responses.
   - Consider HTTP 2xx with a parseable JSON response as valid.
   - Avoid logging the full key.

5. Meta API update:
   - After validation, call Meta API to import the key.
   - Use an idempotent import endpoint so repeated messages do not create duplicates.
   - Allow metadata such as name, groupName, tags, supported models, and enabled state.
   - Bound request time so a stuck Meta API service does not stall the bridge indefinitely.

6. Local Codex update:
   - After validation and Meta API import, write the key into the configured Codex `auth.json`.
   - Preserve unrelated auth fields.
   - Do not write Codex auth during tests or unconfigured runs.

7. Testing:
   - Unit tests must cover matching, saving, extraction, validation, Meta API import behavior, and streaming event routing without live external services.
   - Meta API route tests must cover create, update, and invalid payload cases.
   - Real local verification must include the configured AI provider and Misskey access where available, and release real verification must fail fast before bridge-managed real verification when scan-handoff readiness is missing, then prove three consecutive bridge-managed passes. A release real pass must not be based only on all-unmatched scanned messages.
   - Real local verification may use a configured public scan handoff probe to avoid posting a real API key into Misskey history, but that mapping must be limited to the bridge-managed verification runner.
   - A token-safe scan handoff input check must be available to diagnose whether recent configured-room history contains a current-rule matched key-like input or public probe before running the heavier real gate, and `verify:release:real` must use that check before starting bridge-managed real verification.
   - Real local verification should include a temporary Meta API instance when the main local service is not already running.

## Non-goals

- A Chrome extension is not part of the first implementation. The local service is the default because it can write files, validate keys, and call Meta API reliably.
- It does not try to reverse-engineer every Misskey fork's private chat payload. Event path and text extraction are configurable.
- It does not store raw secrets in logs.

## Acceptance Criteria

- A user can configure Misskey host/token/channel/events, sender rules, prefix/regex, output file, validation Base URL, and Meta API URL/token.
- A matching incoming message produces a saved file.
- A matching message containing a valid API key triggers Meta API import.
- A matching valid key updates the configured local Codex auth file.
- Duplicate imports update the existing Meta API downstream key instead of failing.
- Repeated key messages do not create unbounded duplicate validation/import requests.
- A one-shot scan can read recent configured-room history and report status counts without logging message contents.
- A scan handoff input check can report missing public-probe or sender-rule evidence without logging message contents, tokens, keys, raw room ids, or raw message ids.
- Tests pass locally for the bridge project and the touched Meta API route.
