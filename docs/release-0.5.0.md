# Release 0.5.0

## Scope

- Carry forward the 0.4.0 protected Meta API import-write verification changes.
- Include the updated work queue evidence for the 0.4.0 local release, publication readiness, and NAS deployment target probe.
- Keep existing `v0.4.0` historical tag untouched by advancing the current release stage to 0.5.0.

## Verification

These are historical 0.5.0 release-preparation results. They describe the run that produced this release note and must not be treated as current checkout evidence after later edits.

- Historical `npm run verify:release` passed with script syntax checks, 122 passed / 1 skipped unit tests, and clean staged and unstaged whitespace checks.
- Historical `npm run verify:release:real -- config.local.json 300000 5` passed with real Misskey, real Responses validation through `https://ai2.hhhl.cc/v1/responses`, real bridge-managed Meta API import, Codex auth update, and 5 real Misskey room messages scanned.
- The historical real verification completed in 32400ms. The temporary Meta API became healthy in 17293ms, the downstream route import finished at 17144ms, and the final Meta API import took 3080ms.
- Historical real AI validation took 28595ms and succeeded on the second attempt after a transient 502 response, proving the bridge-managed validation retry path with real provider traffic.
- The historical probe report recovered the pending Meta API check from the protected import write with `protectedWriteVerified=true`, `importAction=created`, and `importId=1`.
- The historical real scan read 5 configured-room messages in 856ms actual scan time with no scan errors. That proves historical scan reachability, not current scan-path key handoff after later gate tightening.
- Current checkout validation must rerun `npm run verify:release`; rerun `npm run verify:release:real -- config.local.json 300000 5` before treating the checkout as locally releasable when a configured `validation.testKey`, `OPENAI_API_KEY`, or active Codex validation credential is available. After release checks, the current real gate checks scan-handoff readiness with the same scan limit before starting bridge-managed real verification, then requires at least one imported handoff from the Misskey scan path during each real verification pass. That handoff can be a matched real key, or a matched public probe that the bridge-managed verification runner maps to the local validation credential. Use `verification.scanHandoffProbeKey` for that proof when posting a real key into Misskey history would expose a secret.

Current checkout evidence after the stricter scan handoff gate:

- Current `npm run verify:release` passed with script syntax checks, 164 passed / 1 skipped unit tests, and clean staged and unstaged whitespace checks.
- Current token-safe `npm run verify:scan-handoff -- config.local.json 100` reached real Misskey history and fetched 100 configured-room messages with no scan errors, but failed readiness because no allowed-sender handoff probe was observed.
- Current `npm run verify:real -- config.local.json 300000 5` reached real Misskey, real Responses validation through `https://gancaopu.com/v1/responses`, real bridge-managed Meta API import, and Codex auth update, but failed the strict scan handoff requirement because the 5 scanned messages were all unmatched and the configured probe was not observed.
- Current real verification startup improved after splitting temporary Meta API health readiness from route readiness: health passed in 591ms, route import completed at 20784ms, the Meta API import took 7238ms, and the full run ended in 32165ms. Import and scan still wait for route-ready before writing to the real downstream-key route.
- Current release-real performance was tightened further by adding `real-verify-with-metapi.mjs --passes N`; `verify:release:real` now satisfies the default three-pass requirement inside one runner process and one temporary Meta API child instead of paying sibling route startup three times. Unit coverage verifies that release-check passes `--passes 3` and that invalid pass counts fail before startup. Current `node scripts/real-verify-with-metapi.mjs config.local.json 300000 5 --passes 3` reached real Misskey, real Responses validation, temporary Meta API import, and Codex auth, then stopped after pass 1 because the configured scan handoff probe was still not observed; the report showed `passesRequested=3`, `passesCompleted=1`, health readiness 314ms, route import 30667ms, and total duration 42610ms.
- Latest `npm run verify:publish` failed only because `HEAD` is not tagged as `v0.5.0`. No tag or push was performed while strict real release evidence remains blocked.
- Latest token-safe `npm run verify:scan-handoff -- config.local.json 100` again fetched 100 configured-room messages with zero scan errors, found zero allowed-sender messages under current rules, found zero content/key-like matches, and failed with `no_allowed_sender_messages`; the current token user still does not match sender rules.
- Scan handoff diagnostics now overlap room history, current-token sender-rule identity, and validation-credential safety checks, read multiple configured rooms with bounded concurrency, and include phase/total/per-room timing plus the final wait-mode failure code and next action. Latest real output still failed on the external handoff input, but showed the check itself completing with total duration 1326ms, room scan 1294ms, sender-rule identity 1236ms, and validation credential safety check 73ms. The `no_allowed_sender_messages` failure now also includes token-safe action lines for identifying an allowed sender, posting the public probe under current content rules, and using the wait command while Misskey history catches up.
- `npm run verify:release-status -- config.local.json 100` is available as a token-safe status aggregator for the non-real release gate, scan-handoff readiness, and publish gate. It reports the current next action without tagging, pushing, deploying, or replacing the strict real release gate.

## Known Operational Notes

- This checkout now has a git push remote: `origin dev-211:/share/homes/forlxy/git/misskey-key-bridge.git`. Private publication is still gated by a clean worktree, the matching version tag at `HEAD`, and `npm run verify:publish`; the current missing local gate is the `v0.5.0` tag at `HEAD`.
- SSH `dev-211` is reachable, but no existing `misskey-key-bridge` deployment path was found under `/share/homes/forlxy` or `/share/Container/Docker`; NAS deployment has no confirmed target yet. A git push remote is not, by itself, deployment evidence.
