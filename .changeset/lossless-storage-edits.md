---
"@pluv/io": minor
"@pluv/persistence-redis": minor
"@pluv/persistence-cloudflare-transactional-storage": minor
---

`storageEdits.subscribe` keeps each change until the subscriber returns and the room has saved the document. The same change can be sent again if the subscriber throws or the room restarts.

The Redis and Cloudflare persistence packages keep those changes with the document.
