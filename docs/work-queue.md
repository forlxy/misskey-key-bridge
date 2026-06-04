# Work Queue

Phase | Slice | Status | Evidence
--- | --- | --- | ---
P0 | Documentation and project skeleton | done | `docs/prd.md`, `docs/architecture.md`
P1 | Bridge core implementation | done | `npm test` passed, 28 passed / 1 Windows ACL skip
P2 | Responses validation, room filtering, Codex auth update | done | `npm test`; real Responses validation returned HTTP 200
P3 | Real Misskey access probe | done | `POST /api/i`, `POST /api/chat/rooms/show`, and short streaming connection succeeded
P4 | Meta API import verification | needs-current-service | Previous temporary loopback Meta API verification passed, but the current local `127.0.0.1:4000` service is not listening; `npm run probe -- config.local.json` now reports `ECONNREFUSED 127.0.0.1:4000`
P5 | Runtime performance and timeout hardening | done | bounded event queue with optional stale wait rejection, duplicate successful key import coalescing, validation/Meta API/probe abort timeouts, unref'ed cleanup timers, optional idempotent import retries, import-test Meta API preflight, concise fatal CLI errors, and startup config validation; latest `npm test` passed, 75 passed / 1 Windows ACL skip
P6 | Real room timeline scan | done | `chat/messages/room-timeline` verified on target instance; `npm run scan -- config.local.json 5` scanned 5 real messages, all unmatched, queue dropped=0
P7 | Probe diagnostics and real AI recheck | done | `npm test` passed, 75 passed / 1 Windows ACL skip; real Responses validation returned HTTP 200 through `https://ai2.hhhl.cc/v1/responses`; Meta API probe now checks public health before protected routes and reports connection-refused causes
P8 | Direct real import smoke entry | done | Added `npm run import-test -- config.local.json` for validating and importing `OPENAI_API_KEY` without waiting for a matching Misskey message; current run stops at Meta API preflight and returns structured failure: `ECONNREFUSED 127.0.0.1:4000`
