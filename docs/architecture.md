# Architecture

## Components

- `config`: reads JSON config and environment overrides.
- `misskeyStream`: owns WebSocket connection, channel subscription, event dispatch, and reconnect loop.
- `message`: normalizes unknown Misskey payloads into sender/content fields.
- `matcher`: checks sender and content rules.
- `storage`: writes matched content in overwrite or append mode.
- `keyExtractor`: extracts a candidate API key.
- `keyValidator`: validates a key through an OpenAI-compatible Responses call by default, with a legacy chat completions option.
- `metapiClient`: imports a validated key into Meta API.
- `codexAuth`: writes a validated key into the local Codex `auth.json` when explicitly configured.
- `asyncQueue`: bounds concurrent message processing so a burst of chat events cannot create unbounded external requests.
- `keyRegistry`: coalesces in-flight duplicate keys and skips repeated external imports during the configured TTL.
- `pipeline`: wires the pieces together for one message.

## Misskey Notes

Misskey's public real-time integration is the Streaming API over WebSocket, usually at:

```text
wss://{misskey-host}/streaming?i={access-token}
```

Clients subscribe by sending a `connect` message with a channel name and local id. Chat/group-like features have changed across Misskey versions and forks, so this project keeps channel names, event names, and payload paths configurable.

For this deployment target, `POST /api/chat/rooms/show` was verified against `https://dc.hhhl.cc/` for the configured room, and the stream connection to `wss://dc.hhhl.cc/streaming` opens successfully with the provided access token. The main stream can be quiet when no relevant message is being sent, so room matching remains payload-based through configurable `roomIdPaths`.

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
- Saved output files are written with restrictive file permissions where the platform supports POSIX modes.
- Codex auth updates are disabled unless `codexAuth` is configured, and writes are atomic.
- Validation, Meta API, and probe requests use abort timeouts to avoid indefinite hangs.
- Meta API authentication uses the same bearer token style as other Meta API management calls.
- Local config examples use placeholders only.
