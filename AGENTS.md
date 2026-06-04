# Project Rules

- Keep the service lightweight. Do not add runtime dependencies unless the standard Node.js API cannot do the job.
- Keep secrets out of committed config. Use environment variables or local JSON files ignored by git.
- Core behavior must be testable without a live Misskey server or a live AI API provider.
- Listener, matching, persistence, validation, and Meta API update logic must remain separate modules.
