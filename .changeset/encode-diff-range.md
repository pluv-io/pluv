---
"@pluv/types": minor
"@pluv/crdt": minor
"@pluv/crdt-yjs": minor
"@pluv/crdt-loro": minor
---

`encodeDiffRange` returns the operations between two state vectors, or nothing when that span is empty.

`readUpdateSpan` reports where an update starts and where it ends. `readUpdateVersion` is still the end. A later snapshot holds the bytes a missing edit never delivered. The start clocks name the end of that gap, and the range cuts only the gap so later edits stay their own steps.

Breaking for external `CrdtDocLike` implementations: both methods are new required members.
