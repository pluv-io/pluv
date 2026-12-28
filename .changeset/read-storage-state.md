---
"@pluv/io": minor
"@pluv/platform": minor
"pluv": minor
---

A host can now read the live encoded document, its state vector, and the edit `seq` that document covers.

The read flushes admitted storage edits first. It returns nothing when the room is empty or a change still has no `seq`. It does not write the customer's snapshot.
