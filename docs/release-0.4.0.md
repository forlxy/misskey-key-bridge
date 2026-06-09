# Release 0.4.0

## Scope

- Tighten bridge-managed real verification so Meta API readiness can be reused without repeating a protected list read.
- Treat the protected `/api/downstream-keys/import` write as the Meta API proof, then recover the probe report only when the import response proves a real write or idempotent update happened.
- Keep the probe failure strict when import does not prove a protected write, instead of allowing readiness alone to pass the release gate.
- Raise only the bridge-managed real verification Meta API import timeout to 60000ms, so slow local sibling route writes do not fail the real release gate while normal service defaults stay unchanged.

## Verification

- These are historical 0.4.0 verification results. They must not be treated as current checkout evidence after later edits.
- Historical `npm run verify:release:real -- config.local.json 300000 5` passed with release script checks, unit tests, real Misskey, real Responses validation through `https://ai2.hhhl.cc/v1/responses`, direct real bridge-managed Meta API import, Codex auth update, and 5 real Misskey room messages scanned for reachability.
- The historical real verification completed in 14386ms. The temporary Meta API became healthy in 7902ms, the downstream route import finished at 7797ms, and the final Meta API import took 4088ms.
- The probe report recovered the pending Meta API check from the protected import write with `protectedWriteVerified=true`, `importAction=created`, and `importId=1`.
- `npm run verify:release` and `npm run verify:release:real -- config.local.json 300000 5` passed with script syntax checks, 122 passed / 1 skipped unit tests, and clean staged and unstaged whitespace checks.
- `node --test test/realVerifyRunner.test.js` passed all 12 focused real verification runner tests.

## Known Operational Notes

- At this historical 0.4.0 snapshot, this repository had no git push remote configured. Current push/deployment status must be checked from the current checkout.
- The previous `v0.3.0` tag is kept as historical release evidence and points at the earlier lightweight Meta API adapter commit.
- This repository has no browser UI; release verification is CLI and service oriented.
