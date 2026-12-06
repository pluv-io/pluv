---
"@pluv/client": minor
"@pluv/io": minor
"@pluv/types": minor
---

Added `room.server.presence` and `room.server.storage` to call treaty procedures on the server.

```ts
await room.server.presence.select({ id: "item-1" });
await room.server.storage.addMessage({ text: "hello" });
```

```ts
await room.server.presence("select", { id: "item-1" });
await room.server.storage("addMessage", { text: "hello" });
```
