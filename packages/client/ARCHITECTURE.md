# Maintainer guide for `@pluv/client`

This doc is a map of the client. Use it when you are changing `packages/client` or the IndexedDB addon that replaces its storage store.

User-facing room behavior is the MDX under `apps/docs/content/docs/` on your checkout (`guides/rooms/client.mdx`, `guides/storage/loading.mdx`, `guides/presence.mdx`). Client `prepare` timing is [`architecture/treaty-procedures.mdx`](../../apps/docs/content/docs/architecture/treaty-procedures.mdx). The server's view of the same `$` events is [`packages/io/ARCHITECTURE.md`](../io/ARCHITECTURE.md).

`@pluv/react` only wraps this package (`createBundle`). Change the client when the behavior is in the socket or the document, and the React package when the behavior is a hook.

## Who owns what

| You need                                              | Look at                                                                                  |
| ----------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Endpoints, `createRoom`, one room instance            | `packages/client/src/PluvClient.ts`, `createClient.ts`                                   |
| Socket, protocol, heartbeat, reconnect                | `packages/client/src/PluvRoom.ts`                                                        |
| Storage reads, raw fields, and field listeners        | `packages/client/src/createStorageApi.ts` (`PluvRoom.storage`)                           |
| Hold remote updates until the doc has loaded          | `packages/client/src/StorageSync.ts`                                                     |
| Apply encoded bytes, undo, initial seed               | `packages/client/src/CrdtManager.ts`                                                     |
| Local updates kept across reload (default is a no-op) | `packages/client/src/StorageStore.ts`. IndexedDB replacement: `packages/addon-indexeddb` |
| Presence for me and others                            | `packages/client/src/UsersManager.ts`, `UsersNotifier.ts`                                |
| In-flight `$listUsers` and treaty invokes             | `packages/client/src/PendingRequestManager.ts`                                           |
| App events (names without `$`)                        | `packages/client/src/EventNotifier.ts`                                                   |
| Connection and storage state subjects                 | `packages/client/src/StateNotifier.ts`                                                   |
| Tests without a server                                | `packages/client/src/MockedRoom.ts`                                                      |

`PluvClient` builds a `PluvRoom`. The room owns the WebSocket. The CRDT library stays behind `CrdtManager` and `CrdtDocLike`. Yjs and Loro stay in `@pluv/crdt-yjs` and `@pluv/crdt-loro`.

## Connect order

`connect` runs only from `Closed`, `Unavailable`, or `Untouched`. A second call while `Connecting` or `Open` returns.

1. Initialize the storage store (no-op unless an addon replaced it).
2. Fetch an auth token and open the WebSocket. A failed auth destroys the store, schedules reconnect, and calls `onAuthorizationFail`.
3. On `open`, the connection becomes `Open` and a heartbeat starts (every 10 seconds).
4. The server sends `$registered` (self). The client stores the connection id, user, and presence, then sends `$initializeSession` with current presence, the doc state vector, and a local update. That update is the storage-store backlog when one exists, otherwise the factory's initial state.
5. The server sends `$storageReceived` (self). The client applies that payload, then drains anything `StorageSync` held, sets storage to `Synced`, and sends `$updateStorage` of the full encoded state with origin `$initialized`.

Until step 5 finishes, `storage.*.getRawField()` stays unloaded. Treaty storage procedures throw until storage is loaded. Presence procedures throw until the local user exists.

## Remote storage

Most server frames can be applied as they arrive. Document bytes cannot, because `$storageUpdated` and `$storageDiff` can show up before `$storageReceived` has seeded the doc.

`StorageSync` holds those updates while `isReady` is false. `$storageReceived` calls `markReady()` and applies the queue with origin `$storageUpdated`. After that, `$storageUpdated` goes straight to `_applyRemoteStorage`.

`CrdtManager.applyUpdate` drops the update when the doc is not initialized yet. `initialize` skips a second call and warns. Seeding happens in `_handleStorageReceivedMessage`, which uses `initialize` or `applyUpdate` depending on `changeKind` (`empty`, `initialized`, or unchanged).

Origins on the doc:

| Origin            | Meaning                                                                               |
| ----------------- | ------------------------------------------------------------------------------------- |
| `$initialized`    | Bytes applied from `$storageReceived`                                                 |
| `$storageUpdated` | Bytes applied from a later server delta or from the held queue                        |
| Anything else     | A local edit. `observeCrdt` writes it to the storage store and sends `$updateStorage` |

`observeCrdt` returns immediately for `$initialized` and `$storageUpdated`, so those bytes are not sent back to the server.

`$storageUpdated` and `$storageDiff` with no `connectionId` are ignored. The server uses connection id `"$server"` when it wants clients to apply a snapshot flush. That id is present, so the client applies the frame.

If a `$syncStorage` reply does not move the doc and the doc still reports pending state, `noteStall` warns once. `clearStall` runs when a later update arrives or when pending state clears. The next catch-up is another `$syncStorage`.

## Reconnect

`_closeWs` resets `StorageSync` and detaches the doc observer. Updates still held from the old socket are dropped. The next session seeds again from `$storageReceived`. Frames that arrive on the new socket before that seed wait in a fresh `StorageSync`.

Close codes that retry: `1001`, `1006`, `1011`, `1012`, `1013`, `1014`. Those set the connection to `Unavailable` and call `_reconnect`. Any other code sets `Closed` and stops. Storage that was `Synced` becomes `Offline` on close. Storage that was still loading becomes `Unavailable`.

`disconnect` sets `Closed`, destroys the doc, and swaps in an empty one. `_reconnect` returns immediately when the state is `Closed`, so a manual disconnect stays down until the app calls `connect` again.

The heartbeat sends the exact string `{"type":"$ping","data":{}}` so the server can match it. Cloudflare answers that on the Durable Object before the room runs. If `$pong` does not arrive within 2 seconds, the client reconnects.

Reconnect backoff is clamped between 1 second and 60 seconds.

## Things that tend to break

- Apply a `$storageUpdated` frame only after `StorageSync` is ready. Before that, `hold` it.
- Do not send `$initialized` or `$storageUpdated` origins back out as `$updateStorage`. `observeCrdt` exists so local edits are the only ones that hit the wire.
- Do not call `CrdtManager.initialize` twice on the same doc. The second call is ignored.
- A frame with no `connectionId` is dropped in the storage handlers. Snapshot flushes still arrive, with connection id `"$server"`.
- Keep the heartbeat payload as that stable string. A structured send that changes the bytes will miss the Cloudflare auto-response.
- `disconnect` must stay `Closed`. Reconnect logic that treats every close as retry will fight a user who left the room.
- Storage-store updates are sent inside `$initializeSession` and applied again from `$storageReceived` when `changeKind` says the server already has a doc. Read both paths before changing either.

## Where to start

| You are changing                 | Start here                                                                        |
| -------------------------------- | --------------------------------------------------------------------------------- |
| Join or the first storage seed   | `_handleRegisteredMessage`, `_handleStorageReceivedMessage`                       |
| A live document delta            | `_handleStorageUpdatedMessage`, `_applyRemoteStorage`, `StorageSync`              |
| Catch-up after pending bytes     | `_settleStorageDiff`, `_requestStorageDiff`, `_handleStorageDiffMessage`          |
| A local edit going to the server | `_observeCrdt`                                                                    |
| Reconnect or heartbeat           | `_onClose`, `_reconnect`, `_heartbeat`, `_onOpen`                                 |
| Presence                         | `_handlePresenceUpdatedMessage`, `UsersManager`                                   |
| Treaty invoke                    | `_assertServerProcedureReady`, `_requestServerProcedure`, `PendingRequestManager` |
| A new built-in `$` event         | `_onMessage`, then the server files in [`AGENTS.md`](../../AGENTS.md)             |
