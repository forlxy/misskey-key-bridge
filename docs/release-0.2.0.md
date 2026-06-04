# Release 0.2.0

## Scope

- Monitor configured Misskey chat room messages from both live streaming and one-shot room timeline scans.
- Match the configured sender and `sk-` content rule without logging full keys.
- Save matched content locally, validate keys through OpenAI-compatible Responses, import valid keys into Meta API, and update configured Codex auth.
- Bound runtime concurrency, duplicate key processing, and external request timeouts.

## Verification

- `npm test`: 42 passed, 1 skipped on Windows ACL mode checks.
- `npm run scan -- config.local.json 5`: scanned 5 real room messages, all unmatched.
- Temporary loopback Meta API service: health check passed, bridge probe passed Misskey, history, AI Responses, Meta API, and Codex auth checks.

## Known Operational Notes

- `config.local.json` contains local secrets and is intentionally ignored by git.
- A running Meta API service is required for normal `npm start` imports when using the default local config.
- This repository has no remote configured yet, so the release tag is local until a private remote is added.
