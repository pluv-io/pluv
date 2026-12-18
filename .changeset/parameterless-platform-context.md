---
"@pluv/io": patch
"@pluv/platform": major
"pluv": patch
---

The hosted `context` callback takes no arguments.

Read room environment variables from `process.env`. They are on `process.env` before your server module loads. Only strings are copied. Cloudflare still passes `{ env, state }` into its context callback.

`sessions` is no longer part of the room context passed to `createRoom`.
