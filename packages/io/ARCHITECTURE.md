# Maintainer guide for `@pluv/io` and platform

This doc is a map of the server code. Use it when you are changing `packages/io`, the platform packages, or the CLI room supervisor.

The user-facing explanation of how a room works (frames, snapshots, the hosted split) lives in MDX under `apps/docs/content/docs/architecture/`:

- [`concepts.mdx`](../../apps/docs/content/docs/architecture/concepts.mdx)
- [`messages.mdx`](../../apps/docs/content/docs/architecture/messages.mdx)
- [`task-sequencing.mdx`](../../apps/docs/content/docs/architecture/task-sequencing.mdx)
- [`hosted.mdx`](../../apps/docs/content/docs/architecture/hosted.mdx)
- [`storage-edits.mdx`](../../apps/docs/content/docs/architecture/storage-edits.mdx)
- [`treaty-procedures.mdx`](../../apps/docs/content/docs/architecture/treaty-procedures.mdx)
- [`operators.mdx`](../../apps/docs/content/docs/architecture/operators.mdx)

The practical `storageEdits.subscribe` guide is [`edits.mdx`](../../apps/docs/content/docs/guides/storage/edits.mdx).

Read those files on whatever branch you have checked out. The site at [docs.pluv.io](https://docs.pluv.io/docs) can lag behind `main`.

## Room vs session manager

`IORoom` is the room. It holds the live document, your event router, treaty procedures, and listener callbacks. When something happens, it decides what should happen and returns **effects**: the frames that ought to go out on the wire.

`RoomSessionManager` is the session manager. It owns the WebSockets. It runs work one task at a time, calls into the room, and sends frames to clients. It also runs the snapshot timer, ping and GC logic, and the retry queues.

The split exists so the same room logic can run in one process, or behind RPC when the room lives in a hosted Worker facet.

If the session manager needs the room, it should only use `room["~"]` (`IORoomInternal` in `packages/io/src/types.ts`). The public methods on `IORoom` are for app setup, not for the session manager.

## Two ways we run the same code

### In one process

This is the usual Node setup (`platform-node`) or a single Cloudflare Worker without facets.

1. `PluvServer.createRoom` gives you an `IORoom`.
2. `manageSessions(room)` attaches a `RoomSessionManager` in the same isolate.
3. `room["~"]` is the real `IORoom` implementation.

### Hosted (CLI room supervisor)

Sockets and the document do not share an isolate.

| Piece         | Where it lives                                             | What it does                                                                               |
| ------------- | ---------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| Supervisor DO | `packages/cli/src/room/supervisor.ts`                      | WebSockets, `RoomSessionManager`, `platformPluv` or `platformCloudflare` on the supervisor |
| User facet    | `packages/platform/src/RoomFacet.ts` (via `loadUserFacet`) | Document, treaty, listeners; each room call is RPC into `room["~"]`                        |

If a handler needs I/O (for example treaty storage `prepare`), the facet returns `{ $suspended: true }` right away. When the work finishes, frames go back through an `RpcTarget` the facet keeps alive (`RoomDelivery`, `StorageProcedureDelivery`, and `dup()`).

Hosted bugs often touch three places: `io`, `platform`, and `cli/src/room`. Fixing only `packages/io` is usually not enough.

### Hosted: one client message

Same ordering as [`messages.mdx`](../../apps/docs/content/docs/architecture/messages.mdx) and [`hosted.mdx`](../../apps/docs/content/docs/architecture/hosted.mdx). The supervisor runs the session manager; the user facet owns `IORoom`.

```mermaid
sequenceDiagram
    participant Client
    participant SM as RoomSessionManager
    participant Facet as RoomFacet
    participant Room as room tilde API

    Client->>SM: WebSocket frame
    SM->>SM: SerialQueue
    SM->>Facet: RPC e.g. message(...)
    Facet->>Room: IORoomInternal call

    alt handler done this turn
        Room-->>Facet: RoomEffects
        Facet-->>SM: plain JSON effects
        SM->>SM: _applyEffects in-process on sync path
        SM->>Client: broadcast and self
    else handler still running
        Room-->>Facet: DeferredResult
        Facet-->>SM: $suspended true
        Note over Facet: keeps RoomDelivery via dup
        Room-->>Facet: promise settles
        Facet->>SM: deliverFrames RPC
        SM->>SM: writeFrames only
        SM->>Client: broadcast and self
        Facet->>Facet: dropStorageUpdates after deliverFrames OK
    end
```

Treaty storage `prepare` is the same shape: `{ $suspended: true }`, then `deliverFrames` or `finish` on `StorageProcedureDelivery`.

## Who owns what

| You need                                               | Look at                                                                                                                                           |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| Message handlers, document, pending storage sends      | `packages/io/src/IORoom.ts`                                                                                                                       |
| Sockets, queue, broadcast, snapshot timer, retries     | `packages/io/src/RoomSessionManager/RoomSessionManager.ts`                                                                                        |
| Room API for session manager or facet                  | `SessionRoom["~"]` in `packages/io/src/types.ts`                                                                                                  |
| One-at-a-time task queue                               | `packages/io/src/SerialQueue.ts` (`finish` steps off, then commits later)                                                                         |
| Ordering treaty storage commits                        | `packages/io/src/CommitGate.ts`                                                                                                                   |
| In-memory doc, pending client updates, seal/generation | `packages/io/src/StorageSnapshot.ts`                                                                                                              |
| Storage-edit batches                                   | `packages/io/src/StorageEdits/StorageEdits.ts`. Down capture lives in `StorageEditDown.ts`. Helpers live in `packages/io/src/StorageEdits/utils/` |
| `storageEdits.subscribe`                               | `packages/io/src/ServerStorageEdits.ts`                                                                                                           |
| Hosted RPC wrapper                                     | `packages/platform/src/RoomFacet.ts`                                                                                                              |
| DO and facet wiring                                    | `packages/cli/src/room/supervisor.ts`, `packages/platform/src/loadUserFacet.ts`                                                                   |
| Cloudflare persistence and hibernation                 | `packages/platform-cloudflare/src/CloudflarePlatform.ts`                                                                                          |
| Node `ws`                                              | `packages/platform-node/src/NodePlatform.ts`, `packages/platform-node/src/NodeWebSocket.ts`                                                       |
| Built-in `$` wire protocol                             | `packages/io/src/createSessionRouter.ts`, `packages/io/src/createStorageRouter.ts`                                                                |

Session `$` events (presence, ping, list users) are routed in the session manager. Storage and user-defined events go through `IORoom._message`.

## What a handler can return

Handlers do not always finish in one turn.

| Situation                            | In one process      | Hosted (facet)                                                             |
| ------------------------------------ | ------------------- | -------------------------------------------------------------------------- |
| Done, send frames now                | `RoomEffects`       | `RoomEffects` (JSON through `RoomFacet`)                                   |
| Still running (e.g. async `prepare`) | `DeferredResult<T>` | `{ $suspended: true }`, then `deliverFrames` or `finish` on the supervisor |
| Slow presence patch                  | `DeferredResult`    | `{ $suspended: true }`, then `deliverPresence`                             |

The session manager runs that work on a `SerialQueue`, and orders prepared storage commits with a `CommitGate`. The user-facing order is [`task-sequencing.mdx`](../../apps/docs/content/docs/architecture/task-sequencing.mdx).

## `SerialQueue` and `CommitGate`

`RoomSessionManager` owns one `SerialQueue`. `run` appends a task to a tail and runs tasks one at a time. A task that is already on the queue cannot `await queue.run()`. That wait includes the running task, so it never settles. `finish` is how a task leaves the line and comes back.

`finish` takes a task and a `commit` callback. The task returns one of three shapes, the same three outcomes as the table above:

| Task returns           | What the queue does                                                                                                                                                    |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `{ value }`            | Runs `commit(value)` before the next task starts                                                                                                                       |
| `{ pending }`          | Releases the queue, waits for the promise, then runs `commit` as a new `run` behind whatever is already on the line. If the promise rejects, `commit` is not scheduled |
| `{ $suspended: true }` | Releases the queue and does not call `commit`. Hosted delivery sends the frames later                                                                                  |

The tail treats a rejected task as done, so one failure does not freeze the tasks behind it. The promise returned to the caller still rejects. Leave that swallow in place.

`ExclusiveUntil` uses the same self-wait rule, and only while room limits are still loading. After `room.limits` is set, its tasks run immediately.

`CommitGate` is not a second queue. It orders prepared storage commits against each other. `reserve` runs when a storage `prepare` has started and the task is still on the line, so the order is the order of the calls, not whichever load finishes first. `previous` settles when the earlier reserved commit calls `finish`. `finish` runs once per reservation. Calling it again does nothing. Skipping it leaves every later prepare waiting.

An unprepared storage procedure does not reserve a commit. It can land between two prepares. The session manager still chains those procedure writes on `_storageWrites`, so a later read waits for them.

Two gates:

- The session manager (`_invokeStorageProcedureForSocket`) waits on `previous` off the queue, then `commitLoadedStorage` runs when that task is back on the line. If the load rejects, it calls `finish` and does not schedule `commit`.
- `RoomFacet` commits immediately when `idle` is true, while the caller's queue is still held. When an earlier commit is still open, the facet reserves, returns `{ $suspended: true }`, and `send` writes after `previous` settles. Waiting inside that RPC would hold the caller's queue.

## `$storageUpdated` is different from most frames

Most broadcast frames are fire and forget. `$storageUpdated` carries document deltas that clients might not have yet, so the server tracks them until a broadcast actually succeeds.

1. The room keeps a list of updates clients have not applied (`StorageSnapshot` pending list).
2. Those updates go out in `$storageUpdated` frames.
3. After a successful broadcast, `dropStorageUpdates` removes them from the pending list (`IORoom._dropStorageUpdates`, `RoomSessionManager._applyEffects`).
4. If the send fails, `queueStorageFrames` puts them back.

On the session manager there are two paths:

- `writeFrames` only pushes bytes to sockets.
- `applyFrames` pushes bytes and clears the pending list for frames that landed.

On hosted setups, `RoomDelivery.deliverFrames` calls `writeFrames` so the session manager does not clear the pending list. The pending list lives on the facet room. After a successful send, `RoomFacet` calls `dropStorageUpdates` on that room. Use `applyFrames` only on the in-process path where the same isolate holds both sides.

Retries (`procedureReplay` in `RoomFacet`, `_unsent` on the session manager) replay normal procedure frames without `$storageUpdated`. Those storage frames wait for the snapshot loop, which calls `flushSnapshot` and may send `$storageUpdated` with connection id `"$server"`. Clients ignore `$storageUpdated` when there is no connection id; server-side writes use that id on purpose.

## Snapshot, persistence, and storage edits

These names get mixed up a lot.

| Name                     | Who runs it                                                | What it is                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ------------------------ | ---------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Snapshot loop            | `RoomSessionManager` (`_snapshotUntilClean`, ~1s debounce) | Writes the full document to platform persistence (DO storage, etc.) and may flush pending `$storageUpdated` to clients                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `StorageSnapshot`        | `IORoom`                                                   | In-memory document and pending client updates. No wall-clock timer of its own.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `onStorageSnapshot`      | Your listener                                              | Your app copying the document to your database. Not the same as the core snapshot pipeline.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `storageEdits.subscribe` | `ServerStorageEdits` then `StorageEdits`                   | At-least-once when a subscriber is set. Call `server.storageEdits.subscribe` before `createRoom`. One subscriber can be attached at a time. Each edit stays until the subscriber returns and a stored snapshot contains that change. The same `seq` can arrive again and is never reused for a different change. A room with no subscriber writes no rows, and a later wake with no subscriber deletes rows left behind. The windows below are where a `seq` and an in-memory draft end up after a throw, a wake, or a new process.                                                                                                           |
| `readStorageState`       | `RoomSessionManager`                                       | On-demand host read. Waits on `_storageWrites`, then runs on `SerialQueue`. Flushes admitted edits, then returns `encodedState`, `stateVector`, and the edit `seq` that document covers. `seq` is that covered edit cursor. `0` means the cursor has not moved. A room with no edit log still returns the encoded document, with `seq` 0. `null` means the room is empty or a draft still has no `seq`. Does not write customer storage or call `onStorageSnapshot`. Flush can deliver, and delivery may drop rows the stored snapshot already covers. Hosted rooms call the same session-manager method, which forwards through `RoomFacet`. |

`seq` only orders these rows. It is not a CRDT clock. The snapshot is the full document. It does not stand in for a change this listener has not been given.

A server-run storage commit may attach an `input` preview of the procedure args. `input.value` is the truncated JSON args. `input.isTruncated`, `input.omittedKeys`, and `input.isTooLarge` describe that cut. The preview is bounded: 128-character strings and omitted key names, 16 array items, 16 nested object keys, depth 4, 64 top-level keys walked, 16 omitted key names, 2048 bytes of `value`, and 64KB of source args. Client-local `$updateStorage` writes keep the procedure name and leave that preview empty. A failed preview looks the same as no preview. The preview is persisted with the row and is not redacted. Delivery, `seq`, and snapshot coverage still use the update bytes.

Pass `{ down: true }` to `storageEdits.subscribe` to capture `down` for each admitted edit. Capture is off by default. When capture is off, the room skips the second document and new edits omit `down`.

When capture is on, `StorageEditDown` keeps a second document at the state before each admitted edit and stores `down` on that edit. That document keeps admitted edits and left-out bytes that already landed. Queued reservation bytes stay off it until that reservation is admitted. After a batch, it may match the live document only when no reservation is still waiting. A resent `seq` delivers the stored `down`. A wake does not recompute it. Subscribing later with `{ down: true }` does not add `down` to rows that were stored without it. Applying `down` later is a new write and merges like any other CRDT update.

If capture fails, the room logs the error, restores the second document, and keeps the admitted bytes, including notices, until a later `note` records them. `capture` and `readStorageState` retry `note` once, then keep the previous snapshot while those bytes are still waiting. An update that cannot be applied to that second document is not inverted.

Closing the room clears unfinished reservations. Waiting `down` bytes and left-out bytes a later inverse still needs stay on `StorageEditDown`, so the close snapshot can retry them. If that retry still fails, close keeps the previous snapshot.

`createRoom` starts room init before it returns, so the subscriber has to attach before that call. `createRoom` copies that subscriber into the room as `storageEdits`, including whether `{ down: true }` was set. The subscriber must return before the room accepts that `seq`.

| What happened                                     | The `seq`                                                                                                                  | The draft still in memory                                                                                                                                                                                                                                                    |
| ------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Append throws before the cursor is saved          | The retry uses the same `seq`. Those rows are rolled back.                                                                 | The drafts stay and are stamped again.                                                                                                                                                                                                                                       |
| Append saves the rows and the cursor, then throws | This process retries that same `seq`. Its cursor in memory is still the old one.                                           | A later `open` on this room drops drafts whose bytes are already stored and delivers the stored `seq`. A new process has an empty log, so it only delivers the stored rows.                                                                                                  |
| The listener throws                               | That `seq` is sent again and stays unaccepted. The next edit takes the next `seq`.                                         | With no write in the callback, the snapshot can still be stored while the row stays unaccepted. A write made inside the callback stays unstamped. The timer is armed. That unstamped draft is what makes `capture` return null, so that attempt keeps the previous snapshot. |
| The same room wakes                               | The cursor is read back from persistence. Stored rows, including ones already accepted, are delivered before anything new. | Stored updates the loaded document does not contain are applied in `seq` order, then unstamped drafts that were not already stored. Those drafts are stamped on the next flush.                                                                                              |
| The room closes while a draft has no `seq`        | `withheld` marks the snapshot clean and returns, so close does not spin.                                                   | The timer is cleared. A same-process wake applies drafts that were not stored. Process death loses those drafts and the live document. A new process loads the previous snapshot and does not see those edits.                                                               |

The opening base and a resent edit run from `open`, before register finishes. A throw there leaves register unfinished.

The retry that still has the old cursor in memory stamps those bytes again. `open` is what drops drafts whose bytes are already stored. Skipping those bytes while stamping would drop that retry, and the listener would not see the row until a later `open`.

An update that arrives before the changes it depends on is reported only after those changes arrive. The part that already applied is saved with the room, and if the room closes before that update is admitted it never appears in `storageEdits.subscribe`. Updates past the document size limit can land in the document and still be left out of that stream. A change left out of that stream has no `down`, including a dropped reservation, an update larger than the document limit, and a fragment that never became an edit.

Easy to misread as a bug:

- `coveredSeq` deletes a prefix only. One accepted row the document cannot decode stops the walk. Later edits are still sent, and they stay stored, including one the snapshot already contains.
- `readStorageState` walks remaining rows by document coverage, not by listener acceptance. An unaccepted row the document already contains is still covered. Remaining outbox rows can start after a prefix the snapshot already deleted. An empty outbox covers the last assigned `seq`.
- An accepted base is deleted when nothing has been snapshotted. The next wake calls `getInitialStorage` again. That call is assumed to return the same bytes.
- A failed open that records nothing leaves `seq` at 0. A later `getInitialStorage` of `null` can take a client seed as `seq` 1.
- Loro `containsUpdate` compares oplog clocks to the import blob's end version. An empty update, and an import blob with an empty end version, count as contained. Yjs `containsUpdate` is a structural check.
- `capture`'s retry loop is unbounded. The room queue is held, so a client write cannot land there. Only a listener that mutates the document on the side can keep it going.
- With no listener, `deleteStorageEdits` is not awaited. A second process that shares Redis and starts without the callback can delete rows a live listener still needs. A live room stays on one process. Cloudflare is one Durable Object.
- Redis and the in-memory adapter replace the whole row for an existing `seq`. Cloudflare's insert keeps an already-accepted row. The room does not append a `seq` again after accept.
- On an append throw, the room remembers landed rows whose `seq` and `update` both match, then retries the stamp with the old in-memory cursor. An adapter that advances the cursor without those rows, or writes a different payload under the same `seq`, is outside that recovery.
- A notice whose bytes differ from the reservation just admitted takes its own `seq`. The same byte string does not take another one.
- A later copy of an update the document already contains does not take another `seq`.

For treaty storage, `LoadedStorage.generation` is captured when `prepare` starts. If the snapshot seals before commit, that commit is dropped (`_commitLoadedStorage`).

## Things that tend to break

- Do not `await queue.run(...)` from a callback that is already on `SerialQueue`. Use `finish`.
- Call `CommitGate.finish` when a prepared commit succeeds and when the load fails. A missed `finish` blocks every later prepare.
- Leave the rejection swallow on `SerialQueue`'s tail. The caller promise is what surfaces the error.
- On Cloudflare, `platform.keepAlive` keeps the isolate up for snapshots, retries, and listener promises.
- The supervisor isolate outlives the user facet. Failed frame delivery goes to `_unsent` on the session manager.
- `facets.get("user")` reuses a running facet and ignores a new startup callback. When the module version changes, the supervisor stores that version and calls `facets.abort("user")` so the next get loads the new code. The facet name stays `user`, so SQLite is kept.
- On Cloudflare Durable Objects, `$ping` and `$pong` are answered by the DO auto-response in `CloudflarePlatform`, not by a room procedure.
- `createIO().platform(...)` must return a new platform instance every time (`AbstractPlatform._initialize`).
- Host storage reads wait on `_storageWrites` so they see prepared treaty writes.

## Where to start in the code

| You are changing                      | Start here                                                                                                                |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Send order or dropping storage frames | `RoomSessionManager._applyEffects`, `_writeFrames`                                                                        |
| A user-defined event                  | `IORoom._message`, `PluvRouter`                                                                                           |
| Join or register                      | `RoomSessionManager.register`, `IORoom._register`, `_initializeStorage`                                                   |
| Treaty storage prepare or commit      | `IORoom._applyStorageProcedure`, `_commitLoadedStorage`; `CommitGate` in session manager `__experimental_storage`         |
| Task order or prepared commit order   | `SerialQueue`, `CommitGate`, `RoomSessionManager._invokeStorageProcedureForSocket`, `RoomFacet` storage apply             |
| Pending storage list                  | `IORoom._queueStorageFrames`, `_dropStorageUpdates`, `_releaseStorage`, `flushSnapshot`                                   |
| Storage state read                    | `RoomSessionManager.readStorageState`, `IORoom._readStorageState`, `StorageEdits.readState`, `RoomFacet.readStorageState` |
| Hosted suspend and deliver later      | `RoomFacet`, `RoomDelivery` and `StorageProcedureDelivery` in `supervisor.ts`                                             |
| A new built-in `$` event              | `createSessionRouter` or `createStorageRouter`, then `packages/client/src/PluvRoom.ts`                                    |
| Host treaty invoke                    | `createHostTreatyProcedureProxy.ts`, `__experimental_storage`, `__experimental_presence`                                  |

## Built-in wire events (`$…`)

Names starting with `$` are protocol, not app events. They are defined in `createSessionRouter` and `createStorageRouter`, merged into the server router, and handled on the client in `packages/client/src/PluvRoom.ts`. The client state machine is in [`packages/client/ARCHITECTURE.md`](../client/ARCHITECTURE.md). Payload shapes live in `packages/types` (`BaseClientEventRecord`, `BaseIOEventRecord`). App events use your `PluvRouter` on `IORoom` with normal names. The files that move together for a new `$` event are in [`AGENTS.md`](../../AGENTS.md).

### Join and registration

- **`$initializeSession`** (client → server, session router): Sent after auth, when the client is ready to join the live room. Carries initial presence and optional CRDT sync hints. The session manager also runs `initializeStorage` for the document half. Others get **`$userJoined`** (broadcast).
- **`$registered`** (server → sender, self): Sent during `register` before the socket is fully live. Confirms the connection id, encoded auth state, and room stats.
- **`$storageReceived`** (server → sender, self): Sent on the same path when storage finishes seeding or catch-up for that connection. Tells the client whether the doc was empty, initialized, or unchanged.

### Presence and who is in the room

- **`$updatePresence`** (client → server, session router): Client or a presence treaty procedure patches presence. Others get **`$presenceUpdated`** (broadcast).
- **`$getOthers`** (client → server): Snapshot of other participants for this user. Reply **`$othersReceived`** (self only).
- **`$listUsers`** (client → server): Paginated participant list. Reply **`$usersPage`** (self only).
- **`$invokePresenceProcedure`** (client → server, session router): Runs a treaty presence procedure on the server for this connection. Reply **`$presenceProcedureResult`** (self). Others still get **`$presenceUpdated`**. Registered via **`rpc`** in `createSessionRouter`; treaty work runs on the **`SessionProtocolHost`** from `RoomSessionManager`. Dispatched with **`_runSessionRpc`** (structured RPC errors, not `$error` alone).
- **`$invokeStorageProcedure`** (client → server, session router, not the storage router): Runs a treaty storage procedure on the server. The commit path is the same as host `__experimental_storage`. Reply **`$storageProcedureResult`** (self) after that commit settles. Others get **`$storageUpdated`**. A storage-edits record includes `user`, `operator`, the procedure name, and a truncated preview of the call args. Same **`rpc`** / host / **`_runSessionRpc`** path as presence invoke.
- **Session RPC** (`$listUsers`, invoke events): Registered with `rpc` on `PluvProcedure.config.rpc` (`reply` + `execute`). Handlers return `{ $replyEvent: { requestId, success, … } }` like other session procedures. `RoomSessionManager._runSessionRpc` reads that config, requires `requestId`, delivers the returned record on self, and maps throws to `success: false` on the configured reply event.
- **Hosted `SessionRoom.treaty`**: On the CLI supervisor, `SessionRoom.treaty` is a stub that must not be read. Treaty invoke passes client payload to `room["~"].applyPresencePatch` / `applyStorageProcedure` (the facet in hosted deploys). Input parsing and procedure lookup happen there, not on `SessionRoom.treaty` in `RoomSessionManager`.

### Keep-alive

- **`$ping`** / **`$pong`**: Client heartbeat; server answers on the self channel. On Cloudflare Durable Objects the platform may answer `$ping` with a DO auto-response before the room runs (`CloudflarePlatform`).

### Document sync (CRDT on the wire)

- **`$syncStorage`** (client → server, storage router): Client asks for a diff against a state vector (or the whole doc). Reply **`$storageDiff`** (self).
- **`$updateStorage`** (client → server, storage router): Client pushes an encoded update (or a treaty storage procedure does). Server integrates into the doc. Others usually get **`$storageUpdated`** (broadcast). If the bytes do not integrate, the server may ask for more history with **`$storageResync`** (self to the sender).
- **`$storageUpdated`** (server → clients): Document delta for clients to merge. Also sent from snapshot flush, treaty commits, and pending-update replay. Special delivery rules apply (see above). Server-origin frames may use connection id `"$server"`.

### Leave and errors

- **`$exit`** (broadcast): A connection left. Carries session id and user.
- **`$error`** (usually self): Procedure or validation failure surfaced to the sender.

### Server pushes (no matching client `$` in the same turn)

- **`$roomStats`**: Throttled live connection counts by participant kind.
- **`$syncStateReceived`**: After register or when the room catches up, lists connection ids that should run a storage sync.

### Quick lookup

| Client sends               | Typical server replies                                | Code                                                               |
| -------------------------- | ----------------------------------------------------- | ------------------------------------------------------------------ |
| `$initializeSession`       | `$userJoined` (+ storage via `initializeStorage`)     | `createSessionRouter`, `RoomSessionManager`                        |
| `$getOthers`               | `$othersReceived` (self)                              | `createSessionRouter`                                              |
| `$listUsers`               | `$usersPage` (self)                                   | `createSessionRouter` (`rpc`), `RoomSessionManager._runSessionRpc` |
| `$invokePresenceProcedure` | `$presenceProcedureResult` (self), `$presenceUpdated` | `createSessionRouter` (`rpc` + protocol host), `_runSessionRpc`    |
| `$invokeStorageProcedure`  | `$storageProcedureResult` (self), `$storageUpdated`   | `createSessionRouter` (`rpc` + protocol host), `_runSessionRpc`    |
| `$ping`                    | `$pong` (self); CF DO auto-response                   | `createSessionRouter`, `CloudflarePlatform`                        |
| `$updatePresence`          | `$presenceUpdated`                                    | `createSessionRouter`                                              |
| `$syncStorage`             | `$storageDiff` (self)                                 | `createStorageRouter`                                              |
| `$updateStorage`           | `$storageUpdated`, maybe `$storageResync`             | `createStorageRouter`                                              |
| (register)                 | `$registered`, `$storageReceived` (self)              | `RoomSessionManager.register`, `IORoom`                            |
| (disconnect)               | `$exit`                                               | `IORoom._close`                                                    |
| (snapshot / commit)        | `$storageUpdated`                                     | `flushSnapshot`, `_commitLoadedStorage`, etc.                      |
| (server origin)            | `$error`, `$roomStats`, `$syncStateReceived`          | `SERVER_ORIGIN_EVENTS`, session manager                            |

## Public API vs internal hooks

- Apps use `createIO`, `PluvServer`, `manageSessions`, `PluvRouter`, `PluvProcedure`.
- Call `server.storageEdits.subscribe` before `createRoom` to receive storage edits.
- The session manager and facet should only call `room["~"]`, not private `IORoom` methods.
- A host that wants the live encoded document asks `sessions.readStorageState()`. That read is not `onStorageSnapshot` and not a second storage-edits stream.
- Tests and unstable helpers: `__internal` in `packages/io/src/internal.ts` (no semver guarantee).
