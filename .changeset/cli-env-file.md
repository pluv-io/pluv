---
"pluv": minor
---

Load shared env files from the workspace root, then from the config directory, and accept `--env-file` on every command.

A monorepo can keep common values at the root. The package next to `pluv.config.ts` can override those keys. `--env-file .env.production` applies after the default files. A variable already set in the shell is still kept.
