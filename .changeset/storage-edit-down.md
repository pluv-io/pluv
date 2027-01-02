---
"@pluv/types": minor
"@pluv/crdt": minor
"@pluv/crdt-yjs": minor
"@pluv/crdt-loro": minor
"@pluv/io": minor
---

A CRDT document can capture the compensating update for one change from the state before that change.

`CrdtDocLike` now requires `captureDown`. `getEmpty` accepts `{ gc }`. Yjs uses that option, and other libraries ignore it. These packages ship in the same fixed group as `@pluv/io`, which is already a major in this release.

Pass `{ down: true }` to `server.storageEdits.subscribe` to include that `down` update on each new storage edit.
