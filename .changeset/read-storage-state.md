---
"@pluv/io": minor
"@pluv/platform": minor
"pluv": minor
---

Added `sessions.readStorageState()`.

Use this when your server needs the current storage of a running room. It returns the encoded document, which you can save and later pass to `getInitialStorage`, plus the state vector and the edit `seq` that document covers. The room does not write a snapshot for this call.
