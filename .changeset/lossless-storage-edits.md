---
"@pluv/io": minor
"@pluv/persistence-redis": minor
"@pluv/persistence-cloudflare-transactional-storage": minor
---

`onStorageEdits` keeps each change until your listener returns and the room has saved the document. The same change can be sent again if the listener throws or the room restarts.

The Redis and Cloudflare persistence packages keep those changes with the document.
