# Work Queue

Phase | Slice | Status | Evidence
--- | --- | --- | ---
P0 | Documentation and project skeleton | done | `docs/prd.md`, `docs/architecture.md`
P1 | Bridge core implementation | done | `npm test` passed, 28 passed / 1 Windows ACL skip
P2 | Responses validation, room filtering, Codex auth update | done | `npm test`; real Responses validation returned HTTP 200
P3 | Real Misskey access probe | done | `POST /api/i`, `POST /api/chat/rooms/show`, and short streaming connection succeeded
P4 | Real Meta API import probe | blocked | `npm run probe` reached Misskey, AI Responses, and Codex auth; local `127.0.0.1:4000` failed because Meta API service is not running
