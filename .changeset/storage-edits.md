---
"@pluv/io": major
---

`onStorageEdits` reports document changes in order. Each one has a `seq` that keeps increasing for the room and is never reused for a different change.

A saved document starts with a `base`. Later changes are edits. Check `kind` before treating an entry as an edit.

That base, and any edit sent again when the room wakes, runs before `register` finishes. Do not wait on the room from those callbacks. A throw there means `register` does not finish.

An update that arrives before the changes it depends on is reported only after those changes arrive. The part that already applied is saved with the room, and if the room closes before that update is admitted it never appears here. Updates past the document size limit can land in the document and still be left out.

If you implement your own persistence, store each edit as well as the history cursor. The Redis and Cloudflare packages already do this.
