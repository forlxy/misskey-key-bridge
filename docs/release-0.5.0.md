# Release 0.5.0

## Scope

- Carry forward the 0.4.0 protected Meta API import-write verification changes.
- Include the updated work queue evidence for the 0.4.0 local release, publish blocker, and NAS deployment target probe.
- Keep existing `v0.4.0` historical tag untouched by advancing the current release stage to 0.5.0.

## Verification

- `npm run verify:release` passed with script syntax checks, 122 passed / 1 skipped unit tests, and clean staged and unstaged whitespace checks.
- `npm run verify:release:real -- config.local.json 300000 5` passed with real Misskey, real Responses validation through `https://ai2.hhhl.cc/v1/responses`, real bridge-managed Meta API import, Codex auth update, and 5 real Misskey room messages scanned.
- The latest real verification completed in 32400ms. The temporary Meta API became healthy in 17293ms, the downstream route import finished at 17144ms, and the final Meta API import took 3080ms.
- Real AI validation took 28595ms and succeeded on the second attempt after a transient 502 response, proving the bridge-managed validation retry path with real provider traffic.
- The probe report recovered the pending Meta API check from the protected import write with `protectedWriteVerified=true`, `importAction=created`, and `importId=1`.
- The real scan read 5 configured-room messages in 856ms actual scan time with no scan errors.

## Known Operational Notes

- This repository still has no git push remote configured, so private publication remains blocked until a remote is added.
- SSH `dev-211` is reachable, but no existing `misskey-key-bridge` deployment path was found under `/share/homes/forlxy` or `/share/Container/Docker`; NAS deployment has no confirmed target yet.
