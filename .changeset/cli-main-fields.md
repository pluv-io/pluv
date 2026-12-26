---
"pluv": patch
---

`pluv build` and `pluv dev` can bundle packages that only publish `main` or `module`.

A server that imported packages such as `dayjs` used to fail the hosted bundle even though Node and TypeScript could import them. Those dependencies are now inlined into `server.js`.
