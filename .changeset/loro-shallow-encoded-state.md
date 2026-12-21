---
"@pluv/crdt-loro": minor
---

`LoroSchema.shallowEncodedState()` opts into Loro shallow snapshots for `getEncodedState()`. Rooms and clients already use that method to encode storage. After a shallow reload, a peer behind the shallow start receives a snapshot, and a local document that cannot merge it is replaced. Unsynced edits that exist only on that local copy are not merged back. A stale IndexedDB backlog behind that start is skipped. Use this when `onStorageEdits` or another store keeps edit history and the saved document should stay smaller.
