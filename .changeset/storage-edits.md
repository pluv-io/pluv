---
"@pluv/io": major
---

`server.storageEdits.subscribe` reports document changes. A saved document starts with a base. Later changes are edits.

If you implement your own persistence, store those edits as well as the document. The Redis and Cloudflare packages already do this.
