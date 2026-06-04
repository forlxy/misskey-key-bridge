# Work Queue

Phase | Slice | Status | Evidence
--- | --- | --- | ---
P0 | Documentation and project skeleton | done | `docs/prd.md`, `docs/architecture.md`
P1 | Bridge core implementation | done | `npm test` passed, 28 passed / 1 Windows ACL skip
P2 | Responses validation, room filtering, Codex auth update | done | `npm test`; real Responses validation returned HTTP 200
P3 | Real Misskey access probe | done | `POST /api/i`, `POST /api/chat/rooms/show`, and short streaming connection with 1 configured channel subscription succeeded
P4 | Meta API import verification | done-with-temporary-route | Current local `127.0.0.1:4000` service is not listening, but `npm run verify:real -- config.local.json 180000 5` passed against the sibling Meta API build's real downstream-key route on a temporary loopback port; import-test created the downstream key and updated Codex auth
P5 | Runtime performance and timeout hardening | done | bounded event queue with optional stale wait rejection, duplicate successful key import coalescing, recovery-sensitive cached and coalesced runtime Meta API preflight before AI validation, validation/Meta API/probe abort timeouts, unref'ed cleanup timers, optional idempotent import retries, shared-preflight real verification, HTTP-polled temporary Meta API readiness, token-safe stream status logs, concise fatal CLI errors, probe/import/scan timing, and startup config validation; latest `npm test` passed, 83 passed / 1 Windows ACL skip
P6 | Real room timeline scan | done | `chat/messages/room-timeline` verified on target instance; latest bridge-managed real verification scanned 5 real messages in 751ms, all unmatched, queue dropped=0, Meta API preflight checks=1, cache hits=1
P7 | Probe diagnostics and real AI recheck | done | `npm test` passed, 83 passed / 1 Windows ACL skip; real Responses validation returned HTTP 200 through `https://ai2.hhhl.cc/v1/responses` in 2224ms during bridge-managed real verification; Misskey Streaming connection and configured subscription succeeded; Meta API probe checks public health before protected routes
P8 | Direct real import smoke entry | done | Added `npm run import-test -- config.local.json` for validating and importing `OPENAI_API_KEY` without waiting for a matching Misskey message; direct default-config run still reports `ECONNREFUSED 127.0.0.1:4000` when no local Meta API service is listening, while `npm run verify:real -- config.local.json 180000 5` verifies the same import path against a temporary real downstream-key route
