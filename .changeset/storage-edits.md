---
"@pluv/io": major
---

`onStorageEdits` reports the document loaded with the room, and numbers every change. Delivery is best-effort. `seq` orders what the room sends, not what you stored.

Each entry in `changes` is a `base` or an `edit`. A `base` is the encoded document and its state vector, sent when a non-empty document is loaded. An `edit` is a later document change. It still has `update`, `user`, `operator`, and `procedure`, and now also the clocks that change ends on. Both kinds carry a `seq` that keeps increasing for the room, including after the room wakes.

Listeners that read every entry as an edit need to check `kind`. `kind: "edit"` has the fields those listeners already read.

The opening base is sent while the room is starting, before register and storage calls proceed. Do not wait on the room from that callback. A later wake does not send it again. The same `seq` may arrive more than once, and it is not reused for a different change. An empty document does not send one. A document the client sends into an empty room is an `edit`.

Do not rebuild the document from this listener alone. It does not report every update in the document. Use the saved snapshot for the full document, and handle the gaps yourself.

- An update that arrives before the earlier changes it depends on is reported only after those changes arrive. The part that applied immediately stays in the document and is saved with the room. If the room closes first, that part never appears here.
- Waiting updates are discarded once they pass the document size limit. They can still end up in the document and will not be listed.
- If the opening base's listener throws, that `seq` is sent again and register does not finish.
- If an edit's listener throws, that `seq` is not sent again, and the next edit takes the next `seq`.

A custom persistence class implements `getStorageHistory` and `setStorageHistory` so that `seq` and the recorded base survive a restart.
