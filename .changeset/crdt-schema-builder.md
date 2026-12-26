---
"@pluv/client": major
"@pluv/react": major
"@pluv/crdt": major
"@pluv/crdt-yjs": major
"@pluv/crdt-loro": major
"@pluv/types": major
---

Replace `yjs.doc((t) => …)` / `loro.doc((t) => …)` with treaty storage schemas and JSON seeds.

Declare storage on the shared treaty with `y.schema({ … })` / `l.schema({ … })` from `@pluv/crdt-yjs/schema` and `@pluv/crdt-loro/schema`. JSON leaves use `json` from `@pluv/crdt/schema`. Live Yjs shared types come from `@pluv/crdt-yjs` (`yjs.yText`, `yjs.yArray`, …). Loro container sugar uses matching names on `@pluv/crdt-loro` (`loro.loroText`, `loro.loroList`, `loro.loroMap`, …). `loro.object` is removed; use `loro.loroMap({ … })` or `new LoroMap()`. Serialized combinator nodes use `$`-prefixed kinds (for example `"$union"`). Room-level `initialStorage` is JSON only. `useRawField` and `getRawField` return native Yjs/Loro types instead of `YjsType` / `LoroType` wrappers. `CrdtType` and `InferCrdtJson` are removed.
