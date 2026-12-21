---
"@pluv/crdt": patch
"@pluv/crdt-loro": major
---

Rewrite `l.loroMap` so dictionary maps take `json.record(...)` and known-key maps take a plain object.

`l.loroMap(value)` is no longer accepted. Use `l.loroMap(json.record(json.string()))` or `l.loroMap(json.record(l.loroText()))` for dictionaries, and `l.loroMap({ message: json.string(), name: json.string() })` for known keys. `json.record` accepts CRDT nodes so those dictionary maps can nest containers. Closed maps reject missing or extra keys when hydrating JSON seeds.
