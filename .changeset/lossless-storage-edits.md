---
"@pluv/io": minor
"@pluv/persistence-redis": minor
"@pluv/persistence-cloudflare-transactional-storage": minor
---

`onStorageEdits` keeps each edit until the listener returns and a document snapshot that contains it has been saved. The same `seq` and the same bytes are sent again after a throw or a restart. A returned base is not kept. A later wake with no snapshot reads `getInitialStorage` again. A failed history write does not replace the stored snapshot. A later wake applies stored edits the loaded document does not contain, then those drafts, before they are stamped.

A custom `AbstractPersistence` implements the storage-edit outbox. The Redis and Cloudflare adapters implement it here. No listener writes nothing, and a room that no longer has a listener deletes rows left behind.
