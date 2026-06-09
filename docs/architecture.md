# Architecture

## Components

- `config`: reads JSON config and environment overrides.
- `misskeyStream`: owns WebSocket connection, channel subscription, event dispatch, reconnect loop, and token-safe connection status events.
- `misskeyChatHistory`: reads recent room messages from `chat/messages/room-timeline` and feeds them through the same pipeline as live events.
- `message`: normalizes unknown Misskey payloads into sender/content fields.
- `matcher`: checks sender and content rules.
- `storage`: writes matched content in overwrite or append mode.
- `keyExtractor`: extracts a candidate API key.
- `keyValidator`: validates a key through an OpenAI-compatible Responses call by default, with a legacy chat completions option.
- `metapiPreflight`: caches and coalesces Meta API availability checks so runtime failures can stop before spending AI validation requests.
- `metapiClient`: imports a validated key into Meta API.
- `codexAuth`: writes a validated key into the local Codex `auth.json` when explicitly configured.
- `asyncQueue`: bounds concurrent message processing so a burst of chat events cannot create unbounded external requests.
- `keyRegistry`: coalesces in-flight duplicate keys and skips repeated successful external imports during the configured TTL.
- `pipeline`: wires the pieces together for one message.

## Misskey Notes

Misskey's public real-time integration is the Streaming API over WebSocket, usually at:

```text
wss://{misskey-host}/streaming?i={access-token}
```

Clients subscribe by sending a `connect` message with a channel name and local id. Chat/group-like features have changed across Misskey versions and forks, so this project keeps channel names, event names, and payload paths configurable.

For this deployment target, `POST /api/chat/rooms/show` was verified against `https://dc.hhhl.cc/` for the configured room, and the stream connection to `wss://dc.hhhl.cc/streaming` opens successfully with the provided access token. The main stream can be quiet when no relevant message is being sent, so room matching remains payload-based through configurable `roomIdPaths`.

`npm run probe -- config.local.json` opens a short Misskey Streaming connection, sends the configured channel `connect` subscriptions, and then closes the socket. After identity succeeds, the room, history, and Streaming checks run concurrently so a slow room timeline request does not delay the stream probe. The report only includes the stream host, success state, and subscribed channel count, not the access token or channel params.

The target instance also exposes `POST /api/chat/messages/room-timeline`. Timeline messages use `text`, `fromUser`, and `toRoomId`, so the default normalization paths include those fields. `npm run scan -- config.local.json 5` can scan the latest five real messages and process matches through the same save, validation, Meta API, and Codex auth flow used by streaming events. Scan output includes duration, final queue statistics, and Meta API preflight statistics so backpressure, dropped events, repeated preflight checks, and concurrency settings are visible in real one-shot verification.

`npm run import-test -- config.local.json` is the direct real-import smoke path. It validates `validation.testKey`, `OPENAI_API_KEY`, or the active Codex `config.toml`/`auth.json` Responses credential, imports that key into Meta API, and updates Codex auth according to config. It does not wait for a matching Misskey message. The JSON report includes total duration plus per-stage timings for Meta API preflight, validation, import, and Codex auth update. Real validation reports include the credential source, the bridge-generated client request id, provider request id when returned, response id when returned, retry attempts, and validation duration so slow or failed AI calls can be correlated with provider logs without printing the key. The direct CLI diagnostics `probe`, `scan`, and `import-test` remove an inherited `NODE_TLS_REJECT_UNAUTHORIZED=0` setting before real network requests and report that as `environment.tlsVerificationDisabledEnvRemoved`.

`npm run verify:real -- config.local.json 300000 5` is the heavier local verification path. It validates the bridge config with the temporary Meta API environment before starting the child process, then starts the sibling `../metapi` build's real downstream-key route on a system-assigned temporary loopback port with a temporary data directory, points the bridge at that real Meta API route through environment overrides, resolves the validation key from explicit config, environment, or Codex local config without printing it, runs probe/import-test/scan with real Misskey and AI provider settings, then stops only the child process it started. Temporary run files are created under ignored `.tmp/real-verify-runs/`, and the temporary Meta API data directory is removed after the run so imported real keys are not left in the repository. The runner keeps an ignored `.real-verify/metapi-empty-template.sqlite` cache for a migrated empty SQLite schema, includes structured Meta API startup stages in its JSON report, including downstream route import timings, starts the temporary HTTP health endpoint before the sibling downstream route finishes importing, records the child `listen:end` hint through IPC with TCP port, temporary readiness file, and stdout fallbacks, and gates Meta API imports on a separate route-ready signal after the real downstream route is registered. That split lets Misskey probe, AI validation, Codex auth, and scan reads overlap expensive route import without treating the route as writable early. On a cold cache, Meta API downstream checks and any scan-triggered import still wait until the healthy empty database has been copied so import-test cannot pollute the reusable cache. After a listen hint, health polling uses a tighter interval and reports `listenHintSource`, `listenHintReceivedMs`, `healthGapAfterListenMs`, `healthPollDelayMs`, and `listenHintLagMs` when the hint source can measure child-side timing, so parent-side child startup or hint delivery lag is visible instead of hidden inside the full readiness wait. Bridge-managed real verification injects shorter Meta API probe timeouts, more protected-route retries, and one transient AI validation retry for the temporary local child, starts the real room scan in parallel with probe/import checks in both in-process and subprocess verification modes, reuses the shared preflight in in-process mode so the protected downstream-key list is checked once, reports both the scan's actual completion time and its overlapped verification-window duration, reports the child-side readiness elapsed time, bridge-side reused-readiness wait, Meta API gate wait, and protected downstream probe duration separately, requires the real scan to return the requested number of messages without `scan_error` and to import at least one handoff from the scan path, either a matched real key or a matched public probe that the runner maps to the local validation credential, reuses the probe leg's real AI validation result for the immediate import-test leg, and can recover a timed-out probe validation when the same-run import-test validation succeeds for the same configured key. Cleanup waits for the child exit listener before sending the shutdown signal, so an immediate child exit cannot be missed during the final stop path. `--passes N` runs N full probe/import/scan passes sequentially while reusing the same temporary Meta API child; pass 1 can still overlap startup, later passes reuse the already registered route and stop at the first failed pass. `--subprocess-checks` keeps the older isolated CLI check mode available for troubleshooting, but it still runs the same pre-child bridge config validation before starting the temporary Meta API process. `npm run verify:release:real` runs normal release checks, then runs the token-safe scan-handoff readiness check with the same scan limit before starting three consecutive real verification passes in one runner process.

To avoid putting a real API key in Misskey history, the in-process bridge-managed verification runner can use `verification.scanHandoffProbeKey`. The probe key is a public marker that must differ from the validation credential and still match `key.extractRegex`; when a real scanned message extracts that marker, only the verification runner maps it to the local validation credential before validation/import. The scan report includes whether the probe was configured and observed, without printing the real credential. `npm run verify:scan-handoff -- config.local.json 100` is a lighter read-only diagnostic for the same input condition: it overlaps configured-room history reads, current-token sender-rule identity checks, and validation-credential safety checks, fetches room history with bounded concurrency, and reports only counts, booleans, durations, and next actions, not message content, tokens, keys, raw room ids, or raw message ids. It removes an inherited `NODE_TLS_REJECT_UNAUTHORIZED=0` setting before real network requests and reports that as a boolean. It can show that an allowed sender still needs to place the public probe, but it does not validate or import a key. The older `--subprocess-checks` mode runs the ordinary CLI and does not enable this mapping.

## Meta API Contract

The bridge calls:

```text
POST /api/downstream-keys/import
```

Expected behavior:

- If `key` does not exist, Meta API creates it.
- If `key` already exists, Meta API updates only fields explicitly sent by the bridge and preserves all other metadata and policy fields.
- Response includes `{ success: true, action: "created" | "updated", item }`.

## Security

- Full API keys are not printed.
- The service only imports a key after validation succeeds.
- Remote Misskey and validation endpoints must use HTTPS. Loopback HTTP is allowed for local Misskey or Meta API development.
- Startup config validation checks required fields, URL schemes, regex syntax, supported validation endpoints, output modes, and non-negative runtime numbers before opening network connections.
- Misskey reconnect, heartbeat, history, and probe timing numbers are validated at startup so malformed runtime tuning fails before the listener opens a stream.
- Saved output files are written with restrictive file permissions where the platform supports POSIX modes.
- Codex auth updates are disabled unless `codexAuth` is configured, and writes are atomic.
- Validation, Meta API, and probe requests use abort timeouts to avoid indefinite hangs.
- Live Misskey Streaming connections use `misskey.connectTimeoutMs` to close a socket that never opens. WebSocket constructor failures, WebSocket error events, failed channel subscriptions, failed heartbeat sends, and synchronous failures from a reconnect callback continue through the normal reconnect backoff instead of crashing the process or waiting for a later close event that may never arrive.
- Request and queue wait timeout timers are unref'ed where the runtime supports it, so short-lived commands are not kept alive only by cleanup timers.
- Probe reports include per-check duration, validation retry attempts, and validation request ids so real runs show whether Misskey, validation, Meta API, or Codex auth is the slow leg and can correlate AI-provider failures without exposing full keys.
- Meta API import can retry transient request failures or temporary 408/429/5xx responses with `metapi.importRetries` / `metapi.importRetryMs`; the import endpoint is idempotent, so retrying does not create duplicate keys.
- Runtime processing and the direct import smoke command check Meta API health before spending a real AI validation request unless `metapi.preflightBeforeImport` is set to `false`.
- Runtime successful Meta API preflight results are cached with `metapi.preflightCacheMs`, failed results use the shorter `metapi.preflightFailureCacheMs`, and concurrent checks are coalesced so repeated matching messages do not hammer a stopped local service while still noticing recovery quickly. The bridge-managed real verification runner reuses the same preflight instance across probe/import/scan, so a successful probe can satisfy the direct import preflight without another protected route request. In in-process verification, the runner also reuses its outer temporary Meta API health readiness and avoids repeating the public health request inside the probe leg.
- Meta API probe checks `/api/desktop/health` before protected routes and can retry health or transient protected route failures briefly with `metapi.probeRetries` / `metapi.probeRetryMs` while a local service starts. Probe output includes `downstreamAttempts` for the protected route. `METAPI_PROBE_TIMEOUT_MS`, `METAPI_PROBE_RETRIES`, and `METAPI_PROBE_RETRY_MS` can override those values from the environment.
- Meta API authentication uses the same bearer token style as other Meta API management calls.
- The runtime event queue can reject stale queued messages with `runtime.eventQueue.waitTimeoutMs`, which keeps recovery from processing an old backlog after a slow external dependency.
- Local config examples use placeholders only.
