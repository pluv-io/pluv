# @pluv/types

## 6.0.0

### Major Changes

- 4058575: `UserInfo` is keyed by person, and rooms expose size without listing everyone.

    - `UserInfo` is `{ data, presence }`. Look up others by `data.id` (`useOther` / `getOther`), not a WebSocket connection id. `getOtherByConnectionId` maps a socket id to that person.

    ```ts
    // Before
    useOther(connectionId, (other) => other.presence.cursor);
    useMyself(({ user }) => user.id);

    // After
    useOther(userId, (other) => other.presence.cursor);
    useMyself(({ data }) => data.id);
    ```

    - `useOthers()` / `getOthers()` still list everyone else who has presence.

    ```ts
    // Before
    others.map((other) => (
      <Cursor key={other.connectionId} user={other.user} />
    ));

    // After
    others.map((other) => (
      <Cursor key={other.data.id} user={other.data} />
    ));
    ```

    - `useRoomStats()` / `getRoomStats()` report live `connectionCount` and `userCount` (including you). Use `userCount` for a viewer count; `useOthers().length` does not include you.

    ```ts
    const { connectionCount, userCount } = useRoomStats();

    const viewers = useRoomStats((stats) => stats.userCount);
    const stats = room.getRoomStats(); // { connectionCount, userCount }
    ```

    - `room.listUsers({ cursor, limit })` pages everyone currently in the room (including you), identities only, on both the client room and server `IORoom`. It is not a live store: people who join or leave while you page can be skipped or duplicated. `limit` defaults to 50 and must be an integer from 1 to 100. Returns `{ success: true, users, pageInfo }` or `{ success: false, error: { code, message } }`. `pageInfo` includes `totalCount` (distinct `(kind, id)` rows for the same `kinds` filter as the page, for that fetch). Client `listUsers` can also fail with `FAILED` if the request times out.

    ```ts
    const room = useRoom();

    const { data, fetchNextPage, hasNextPage } = useInfiniteQuery({
        queryKey: ["listUsers", room.id],
        queryFn: async ({ pageParam }) => {
            const result = await room.listUsers({ cursor: pageParam, limit: 50 });

            if (!result.success) throw new Error(result.error.message);

            return result;
        },
        initialPageParam: null as string | null,
        getNextPageParam: (lastPage) => {
            return lastPage.pageInfo.hasNextPage ? lastPage.pageInfo.endCursor : undefined;
        },
    });
    // result.users: { data }[]
    // result.pageInfo: { endCursor, hasNextPage, totalCount }
    ```

    - Rooms default `maxConnections` to 256. Extra sockets are rejected. Raise `limits.maxConnections` for larger rooms; large values also require `limits.dangerouslyAllowHighPresenceFanout: true`.

- ba6805a: Require Cloudflare WebSocket hibernation and SQLite-backed Durable Object storage.

    `platformCloudflare({ mode: "attached" })` (standard WebSocket API listeners) is no longer supported. Durable Objects must implement `webSocketMessage`, `webSocketClose`, and `webSocketError` and forward them to the room.

    Key-value Durable Object storage is no longer supported. `PersistenceCloudflareTransactionalStorage({ mode: "kv" })` has been removed; persistence always uses SQLite. Create rooms with `new_sqlite_classes` (or `"storage": "sqlite"`). Existing KV-backed namespaces need a new SQLite Durable Object class and a data move—Cloudflare does not offer an in-place storage-backend switch.

- 0ee9d2d: Replace `yjs.doc((t) => …)` / `loro.doc((t) => …)` with treaty storage schemas and JSON seeds.

    Declare storage on the shared treaty with `y.schema({ … })` / `l.schema({ … })` from `@pluv/crdt-yjs/schema` and `@pluv/crdt-loro/schema`. JSON leaves use `json` from `@pluv/crdt/schema`. Live Yjs shared types come from `@pluv/crdt-yjs` (`yjs.yText`, `yjs.yArray`, …). Loro container sugar uses matching names on `@pluv/crdt-loro` (`loro.loroText`, `loro.loroList`, `loro.loroMap`, …). `loro.object` is removed; use `loro.loroMap({ … })` or `new LoroMap()`. Serialized combinator nodes use `$`-prefixed kinds (for example `"$union"`). Room-level `initialStorage` is JSON only. `useRawField` and `getRawField` return native Yjs/Loro types instead of `YjsType` / `LoroType` wrappers. `CrdtType` and `InferCrdtJson` are removed.

- 16bfe64: Remove `@pluv/platform-pluv` and client event routers. Run the room with `@pluv/platform-node` or `@pluv/platform-cloudflare`. Define events on the server with `io.procedure` and `io.router`. Pass `secret` on `.config()`, and pass `authEndpoint` and `wsEndpoint` on the client.
- 4058575: Drop `@pluv/pubsub-redis` and `io.procedure.sync()`. A live room is not split across Node processes; occupancy, presence, and `listUsers` stay local. `@pluv/persistence-redis` still persists CRDT storage, and `platformNode({ persistence })` no longer takes `pubSub`.
- 4058575: Room failures (procedure throws, size limits, rejected registers) now fire `room.subscribe.error` / `useRoomError(callback)` — a callback, not a stored last error.
- 67ab7f2: Build IO with `createIO().platform(...).config({ treaty, secret })`.

    `createIO` is no longer a one-shot call. Named platform helpers only take platform options. Pass `treaty`, `secret`, and `context` to `.config()`.

    ```ts
    // Before
    const io = createIO(
        platformNode({
            authorize: { secret, user: schema },
            context: () => ({ db }),
            crdt: yjs,
        }),
    );

    // After
    const io = createIO()
        .platform(platformNode())
        .config({
            treaty,
            secret,
            context: () => ({ db }),
        });
    ```

    `platformCloudflare` follows the same split. `secret` stays on `.config()`.

- b7a9042: Operators can join a room without appearing as users.

    User lists and counts stay the users in the room. Operators show up only when you ask for them. `listUsers` stays users only.

    ```ts
    const users = useOthers();
    const operators = useOthers((others) => others, { kinds: ["operator"] });
    const operatorCount = useRoomStats((stats) => stats.userCount, { kinds: ["operator"] });
    ```

    ```ts
    const operators = room.getOthers({ kinds: ["operator"] });
    const operatorCount = room.getRoomStats({ kinds: ["operator"] }).userCount;
    ```

    To let an owner in, set `onGetOperator` on `io.server()` and mint with `ioServer.createToken`. The hook returns the treaty user for that owner, and that user is stored on the token. If the hook is missing, returns `null`, or that user is invalid, the token is refused. Connect reads the sealed user until the token expires.

    ```ts
    export const ioServer = io.server({
        onGetOperator: ({ room, operator }) => {
            if (!canOperate(room, operator.id)) return null;

            return { id: `owner:${operator.id}`, name: operator.name };
        },
    });

    const token = await ioServer.createToken({
        request,
        room,
        kind: "operator",
        operator: {
            id: owner.id,
            name: owner.name,
            email: owner.email,
            imageUrl: owner.imageUrl,
        },
    });
    ```

    `getOther` and `useOther` take that user's id for both kinds. Pass `{ kind: "operator" }` for the operator. Omit `kind` and a person who is only an operator is null. Resolvers still receive `user`, and receive `operator` when the caller is an operator. `operator` is `id`, `name`, and `imageUrl`. `email` is only passed to `onGetOperator` while minting. Connect reads the treaty user from the token. An open socket keeps that answer until it disconnects. `user.id` is whoever the hook returns, so use an id that is not a live user's unless they are the same person.

    ```ts
    t.procedure.presence.resolve((_input, { user, operator }) => {
        // operator is null for users
    });
    ```

- 80a5c16: Require authorization for every room connection.

    Open (unauthorized) rooms are removed: `createIO` must configure a `treaty` and `secret`, clients must provide an `authEndpoint`, and connections without a valid token are rejected. Session users are always typed from `treaty.user` (at least `{ id: string }`), not `null`.

- 8fa4d45: Reading `$roomStats`, `$registered`, `$userJoined`, `$presenceUpdated`, and each `$othersReceived` entry breaks. `getRoomStats()` and `useRoomStats()` still return `{ connectionCount, userCount }` for the kinds you ask for.

    `$exit` is unchanged. It still sends `sessionId`, `user`, and `operator`, with no `kind` and no `session`.

    `$roomStats` is now keyed by kind. Each side is `{ connectionCount, userCount }`. The old top-level counts were only users, and operators were a nested copy of the same pair.

    ```ts
    // Before
    {
      connectionCount: 2,
      userCount: 1,
      operators: { connectionCount: 1, userCount: 1 },
    }

    // After
    {
      user: { connectionCount: 2, userCount: 1 },
      operator: { connectionCount: 1, userCount: 1 },
    }
    ```

    `$registered` carries that same object on `stats`. Who you are is a `session`, not more fields beside the counts. `session` is only `kind`, `operator`, `presence`, and `seq`.

    ```ts
    // Before
    {
      connectionCount: 2,
      userCount: 1,
      operators: { connectionCount: 1, userCount: 1 },
      kind: "user",
      operator: null,
      presence: { name: "ada" },
      seq: { presence: 1 },
      sessionId: "session-1",
      state: null,
    }

    // After
    {
      stats: {
        user: { connectionCount: 2, userCount: 1 },
        operator: { connectionCount: 1, userCount: 1 },
      },
      session: {
        kind: "user",
        operator: null,
        presence: { name: "ada" },
        seq: { presence: 1 },
      },
      sessionId: "session-1",
      state: null,
    }
    ```

    `$userJoined`, `$presenceUpdated`, and each `$othersReceived` entry use that same `session` object. The event's own fields stay beside it. `$userJoined` still has `connectionId` and `user`. `$presenceUpdated` still has `user`. An others entry still has `connectionIds` and `data`.

    ```ts
    // Before
    {
      connectionId: "session-2",
      user: { id: "ada" },
      kind: "user",
      operator: null,
      presence: { name: "ada" },
      seq: { presence: 1 },
    }

    // After
    {
      connectionId: "session-2",
      user: { id: "ada" },
      session: {
        kind: "user",
        operator: null,
        presence: { name: "ada" },
        seq: { presence: 1 },
      },
    }
    ```

    `getRoomStats()` and `useRoomStats()` still return that pair for the kinds you ask for.

    ```ts
    const { connectionCount, userCount } = room.getRoomStats();
    const operatorCount = room.getRoomStats({ kinds: ["operator"] }).userCount;
    ```

- 1f6f749: User, presence, metadata, and event inputs all take the same validator libraries:

    - Zod 4.2+
    - ArkType

    The old Zod-like `{ parse, _input }` duck type no longer works.

- ad09444: Treaty presence and storage procedures are callable from the client room, and React hooks match that model.

    - Invoke treaty commands on `room.treaty.presence` and `room.treaty.storage` (same names as on your treaty router). Callable form also works: `room.treaty.presence("select", data)`.

    ```ts
    room.treaty.presence.select({ id: "item-1" });
    room.treaty.storage.addMessage({ text: "hello" });
    ```

    JSON snapshots and native shared types live on `room.storage`:

    ```ts
    room.storage.getData();
    room.storage.messages.getData();
    room.storage.messages.getRawField();
    room.storage.subscribe((storage) => {});
    room.storage.messages.subscribe((messages) => {});
    ```

    Storage procedures throw until CRDT storage is loaded. Presence procedures throw until the local user is available.

    - In React, `useTreaty()` returns those command proxies. Do not destructure them or you lose the bound room. Read CRDT JSON with `storage.useData()` or `storage.messages.useData()`. Native shared types come from `storage.messages.useRawField()`.

    ```ts
    const t = useTreaty();
    t.presence.select({ id: "item-1" });
    t.storage.addMessage({ text: "hello" });

    const snapshot = storage.useData();
    const messages = storage.messages.useData();
    const rawMessages = storage.messages.useRawField();
    ```

    `useData()` can also take a selector. Prefer storage procedures for writes. `useRawField()` is the escape hatch for editors and other cases that need the native Yjs or Loro container.

    - Optional: `createBundle(client, { suspense: true })` makes storage hooks wait until the room has loaded storage. Wrap room UI in `<Suspense>`. `storage.messages.useData()` and `storage.messages.useRawField()` then type as defined values instead of `null` while connecting. If the room closes or storage becomes unavailable before load, the nearest error boundary handles the rejection.

    ```tsx
    const { PluvRoomProvider, storage } = createBundle(client, { suspense: true });

    <PluvRoomProvider room="room-id" initialPresence={{}} initialStorage={{ messages: [] }}>
        <Suspense fallback="Loading storage...">
            <Chat />
        </Suspense>
    </PluvRoomProvider>;
    ```

    ```ts
    const messages = storage.messages.useData();
    const rawMessages = storage.messages.useRawField();
    ```

    Treaty authors: define procedures as before; resolvers receive `user`, a read-only presence snapshot (mutating it does not update the room), and for storage either writable `storage` or lazy `json` on presence procedures. Storage resolvers run inside `room.transact` by default; pass `{ transact: false }` when the client resolver owns its own commit (for example Loro). The server always wraps `resolve` in a transaction.

    ```ts
    const select = t.procedure.presence
        .input(z.object({ id: z.string().nullable() }))
        .resolve(({ id }, { user, presence }) => ({ selectionId: id }));

    const addMessage = t.procedure.storage
        .input(z.object({ text: z.string() }))
        .resolve(({ text }, { storage }) => {
            storage.messages.push([text]);
        });

    export const treaty = t.router({ select, addMessage });
    ```

    ```ts
    const addMessage = t.procedure.storage.input(z.object({ text: z.string() })).resolve(
        ({ text }, { storage }) => {
            storage.messages.push([text]);
        },
        { transact: false },
    );
    ```

    If you use `{ transact: false }` and commit after `resolve` returns, outbound storage updates may not include the procedure name on the wire.

    `prepare` runs in the runtime that invoked the procedure. A client call loads in the browser and syncs the update. The server applies those bytes and does not run `prepare` again. A host call loads on the server. It may be async. It receives the parsed input, the user, the operator, and the presence snapshot. It does not receive the document. `resolve` stays synchronous and receives the loaded value. A client call returns before that write. A host call resolves after the write is broadcast. A failed `prepare` rejects the host call and does not write. `resolve` cannot return a promise.

    ```ts
    const addMessage = t.procedure.storage
        .input(z.object({ text: z.string() }))
        .prepare(async ({ text }) => {
            const id = await loadId(text);

            return { id };
        })
        .resolve(({ text }, { storage }, loaded) => {
            storage.messages.push([`${loaded.id}:${text}`]);
        });

    room.treaty.storage.addMessage({ text: "hello" });
    ```

- 861da09: Define user, presence, and storage once as a **treaty**, then import the same value on the server and the client.

    You no longer split schemas across `authorize.user`, `createIO({ crdt })`, and `createClient({ presence, storage })`. Optional presence/storage procedures live on the treaty and are invoked as `room.treaty.presence.select` / `room.treaty.storage.addMessage`.

    ```ts
    // shared/treaty.ts
    import { createTreaty } from "@pluv/treaty";
    import { json } from "@pluv/crdt/schema";
    import { y } from "@pluv/crdt-yjs/schema";
    import { z } from "zod";

    export const treaty = createTreaty({
        user: z.object({
            id: z.string(),
            name: z.string(),
        }),
        presence: z.object({
            selectionId: z.string().nullable(),
        }),
        storage: y.schema({
            messages: y.yArray(json.string()),
        }),
    });
    ```

    ```ts
    // Before
    const io = createIO()
        .platform(platformNode())
        .config({
            authorize: { secret, user: schema },
            context: () => ({ db }),
        });

    const client = createClient<typeof ioServer>().config({
        authEndpoint: () => "",
        presence: z.object({ selectionId: z.string().nullable() }),
        storage: yjs.storage({
            schema: y.schema({ messages: y.yArray(json.string()) }),
        }),
        initialStorage: { messages: [] },
    });

    // After
    const io = createIO()
        .platform(platformNode())
        .config({
            treaty,
            secret,
            context: () => ({ db }),
        });

    const client = createClient<typeof ioServer>().config({
        authEndpoint: () => "",
        treaty,
        initialStorage: { messages: [] },
    });
    ```

    `y.schema` / `l.schema` are the storage factories (`yjs.storage` / `loro.storage` are removed). Pass `secret` on `.config()`.

    Use `createClient<typeof ioServer>()` when you need server event types. `createClient().config({ treaty, ... })` still works without a server type; pass the runtime treaty so presence and storage infer correctly.

    Treaty user, presence, and client metadata must use Zod 4.2+ or ArkType (Standard Schema and Standard JSON Schema on the same object). See the standard-schema validators changeset for the full validator list.

### Minor Changes

- 048d337: Live storage updates send only the new operations, not the whole document.

    Other clients in the room receive the change itself. Saved storage is still the full snapshot. A client that is missing changes catches up from the server, including when it connects or reconnects.

    An update that depends on changes the server does not have yet is not forwarded to the room. The server asks the sender for that missing history.

- ba18fd7: The session manager can return the treaty's user, presence, storage, and procedure input schemas as one JSON document.

    ```ts
    const sessions = manageSessions(io.server().createRoom(roomId));

    const schema = sessions.getTreatySchema();
    ```

    `getTreatySchema()` returns one document. Presence and storage each carry their schema and their procedures together. A treaty with only a user has `presence: null` and `storage: null`.

    Take a treaty like this:

    ```ts
    import { json } from "@pluv/crdt/schema";
    import { y } from "@pluv/crdt-yjs/schema";

    const t = createTreaty({
        user: z.object({ id: z.string(), name: z.string() }),
        presence: z.object({ selectionId: z.string().nullable() }),
        storage: y.schema({ messages: y.yArray(json.string()) }),
    });

    const select = t.procedure.presence
        .input(z.object({ id: z.string().nullable() }))
        .resolve(({ id }) => ({ selectionId: id }));
    const touch = t.procedure.presence.resolve(() => ({ selectionId: null }));
    const addMessage = t.procedure.storage
        .input(z.object({ text: z.string() }))
        .resolve(({ text }, { storage }) => {
            storage.messages.push([text]);
        });

    export const treaty = t.router({ select, touch, addMessage });
    ```

    `sessions.getTreatySchema()` then returns:

    ```ts
    {
      user: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        properties: {
          id: { type: "string" },
          name: { type: "string" },
        },
        required: ["id", "name"],
        additionalProperties: false,
      },
      presence: {
        schema: {
          $schema: "https://json-schema.org/draft/2020-12/schema",
          type: "object",
          properties: {
            selectionId: { type: ["string", "null"] },
          },
          required: ["selectionId"],
          additionalProperties: false,
        },
        procedures: {
          select: {
            description: null,
            input: {
              $schema: "https://json-schema.org/draft/2020-12/schema",
              type: "object",
              properties: {
                id: { type: ["string", "null"] },
              },
              required: ["id"],
            },
          },
          // This procedure has no `.input()` and no `.describe()`.
          touch: { description: null, input: null },
        },
      },
      storage: {
        schema: {
          kind: "y.doc",
          shape: {
            messages: { kind: "yArray", item: { kind: "string" } },
          },
        },
        procedures: {
          addMessage: {
            description: null,
            input: {
              $schema: "https://json-schema.org/draft/2020-12/schema",
              type: "object",
              properties: {
                text: { type: "string" },
              },
              required: ["text"],
            },
          },
        },
      },
    }
    ```

    `user` and `presence.schema` are the output JSON Schema. Procedure `input` values are the input JSON Schema. `storage.schema` is the CRDT schema tree (`kind` and `shape`).

    The same pieces are available on the treaty:

    ```ts
    treaty.toUserOutputJsonSchema();
    treaty.toPresenceOutputJsonSchema();
    treaty.toStorageSchemaAst();
    treaty.toProcedureSchemas();
    ```

- d763a8a: Added `room.server.presence` and `room.server.storage` to call treaty procedures on the server.

    ```ts
    await room.server.presence.select({ id: "item-1" });
    await room.server.storage.addMessage({ text: "hello" });
    ```

    ```ts
    await room.server.presence("select", { id: "item-1" });
    await room.server.storage("addMessage", { text: "hello" });
    ```

- 8cde8bd: A treaty procedure can carry a description, and a host can read the room back after a call.

    ```ts
    const select = t.procedure.presence
        .describe("Set the caller's selection")
        .input(z.object({ id: z.string().nullable() }))
        .resolve(({ id }) => ({ selectionId: id }));

    const addMessage = t.procedure.storage
        .describe("Append a message to the room")
        .input(z.object({ text: z.string() }))
        .resolve(({ text }, { storage }) => {
            storage.messages.push([text]);
        });
    ```

    `getTreatySchema()` returns that text as `description` beside `input`. A procedure without `.describe()` has `description: null`.

    ```ts
    const sessions = manageSessions(io.server().createRoom(roomId));

    const presence = await sessions.__experimental_presence({ senderId }).select({ id: "item-1" });
    // { selectionId: "item-1" }

    const document = await sessions.getStorageJson();
    // { messages: ["hello"] }
    ```

### Patch Changes

- d10f401: Remove the unused combined `config.resolver` from procedures.

    Event handlers already run via `broadcast`, `self`, and `sync` individually; the merged resolver was never called at runtime.

- 392a989: Align built-in client event payload types with what the server already accepts.

    `$initializeSession` / `$updatePresence` presence and `$updateStorage` update may be `null`, matching runtime handling in the base protocol router.

## 5.2.3

No changes in this release.

## 5.2.2

No changes in this release.

## 5.2.1

No changes in this release.

## 5.2.0

### Minor Changes

- 6b5ee6b: Prevent room teardown from persisting an empty document over saved storage.

    - `IORoom` teardown is now atomic. A second teardown joins the one already in flight instead of re-running it and emitting `onStorageDestroyed` with a document that was already cleared.
    - `IORoom.register` now waits for an in-flight teardown, so a connection arriving mid-teardown re-initializes from storage instead of binding to the cleared document.
    - Added `isDirty()` to `CrdtDocLike`, implemented for the yjs, loro and noop documents. It reports whether a document has ever been written to, and teardown uses it to skip `onStorageDestroyed` for a document that never was. It is not the inverse of `isEmpty()`: deleting all content leaves a document dirty, so emptied storage still persists.
    - Breaking for external `CrdtDocLike` implementations: `isDirty()` is a new required member.

## 5.1.2

No changes in this release.

## 5.1.1

No changes in this release.

## 5.1.0

No changes in this release.

## 5.0.4

No changes in this release.

## 5.0.3

## 5.0.2

## 5.0.1

## 5.0.0

## 4.1.0

## 4.0.2

### Patch Changes

- e1913b3: Upgraded internal dependencies

## 4.0.1

## 4.0.0

### Major Changes

- df5c39c: Update all packages to be ESM only.

### Minor Changes

- 037074e: Migrated build process from tsup to tsdown.

### Patch Changes

- 2eb5def: Bumped dependencies.

## 3.2.2

### Patch Changes

- 8665dbe: Updated types of `createClient` so that the types inferred from `createClient` are flattened and no-longer depend on `@pluv/server`.

## 3.2.1

## 3.2.0

## 3.1.7

## 3.1.6

## 3.1.5

## 3.1.4

## 3.1.3

## 3.1.2

## 3.1.1

## 3.1.0

## 3.0.0

## 2.3.1

## 2.3.0

## 2.2.8

## 2.2.7

## 2.2.6

## 2.2.5

## 2.2.4

## 2.2.3

## 2.2.2

## 2.2.1

## 2.2.0

## 2.1.0

## 2.0.2

## 2.0.1

## 2.0.0

### Patch Changes

- 047a1d8: Moved several internal types to `@pluv/types`.

## 1.0.2

## 1.0.1

## 1.0.0

### Major Changes

- af94706: pluv.io is now stable and production ready!

    With this v1 release, pluv.io will now follow [semantic versioning](https://semver.org/) with more comprehensive release notes for future changes to the library.

    Checkout the [full documentation here](https://pluv.io/docs/introduction) to get started today!

## 0.44.2

## 0.44.1

## 0.44.0

## 0.43.0

## 0.42.0

## 0.41.7

## 0.41.6

## 0.41.5

## 0.41.4

## 0.41.3

## 0.41.2

## 0.41.1

## 0.41.0

## 0.40.2

## 0.40.1

## 0.40.0

## 0.39.1

## 0.39.0

## 0.38.14

## 0.38.13

## 0.38.12

## 0.38.11

## 0.38.10

## 0.38.9

## 0.38.8

## 0.38.7

## 0.38.6

## 0.38.5

## 0.38.4

## 0.38.3

## 0.38.2

## 0.38.1

## 0.38.0

### Minor Changes

- f4ceca3: Updated internal event names to follow a new naming convention.

## 0.37.7

## 0.37.6

## 0.37.5

## 0.37.4

## 0.37.3

## 0.37.2

## 0.37.1

## 0.37.0

## 0.36.0

## 0.35.4

## 0.35.3

## 0.35.2

### Patch Changes

- 81cb692: Fixed type inference of the `authorize` option in `createIO` when used as a function.

## 0.35.1

## 0.35.0

## 0.34.1

## 0.34.0

## 0.33.0

## 0.32.9

## 0.32.8

## 0.32.7

## 0.32.6

## 0.32.5

## 0.32.4

## 0.32.3

## 0.32.2

## 0.32.1

## 0.32.0

## 0.31.0

## 0.30.2

## 0.30.1

## 0.30.0

## 0.29.0

## 0.28.0

## 0.27.0

## 0.26.0

## 0.25.4

## 0.25.3

## 0.25.2

## 0.25.1

## 0.25.0

## 0.24.1

## 0.24.0

## 0.23.0

## 0.22.0

## 0.21.1

## 0.21.0

## 0.20.0

## 0.19.0

## 0.18.0

### Minor Changes

- 99b5ca9: ## Breaking Changes
    - `@pluv/io` has been updated to introduce `PluvProcedure`, `PluvRouter` and `PluvServer`. This change is intended to improve the ergonomics of declaring events and simplifying inferences of event types.

    ### Before:

    ```ts
    // backend/io.ts

    import { createIO } from "@pluv/io";
    import { createPluvHandler, platformNode } from "@pluv/platform-node";
    import { z } from "zod";

    export const io = createIO({
        platform: platformNode(),
    })
        .event("SEND_MESSAGE", {
            input: z.object({ message: z.string() }),
            resolver: ({ message }) => ({ RECEIVE_MESSAGE: { message } }),
        })
        .event("DOUBLE_VALUE", {
            input: z.object({ value: z.number() }),
            resolver: ({ value }) => ({ VALUE_DOUBLED: { value: value * 2 } }),
        });

    const Pluv = createPluvHandler({
        io,
        /* ... */
    });
    ```

    ```ts
    // frontend/pluv.ts

    import { createClient } from "@pluv/react";
    import type { io } from "../backend/io";

    const client = createClient<typeof io>({/* ... */});
    ```

    ### Now:

    ```ts
    import { createIO } from "@pluv/io";
    import { createPluvHandler, platformNode } from "@pluv/platform-node";
    import { z } from "zod";

    const io = createIO({
        platform: platformNode(),
    });

    const router = io.router({
        SEND_MESSAGE: io.procedure
            .input(z.object({ message: z.string() }))
            .broadcast(({ message }) => ({
                RECEIVE_MESSAGE: { message },
            })),
        DOUBLE_VALUE: io.procedure
            .input(z.object({ value: z.number() }))
            .broadcast(({ value }) => ({
                VALUE_DOUBLED: { value: value * 2 },
            })),
    });

    export const ioServer = io.server({ router });

    const Pluv = createPluvHandler({
        io: ioServer, // <- This uses the PluvServer now
        /* ... */
    });
    ```

    ```ts
    // frontend/pluv.ts

    import { createClient } from "@pluv/react";
    import type { ioServer } from "../backend/io";

    // This users the PluvServer type now
    const client = createClient<typeof ioServer>({/* ... */});
    ```

    - `PluvRouter` instances can also be merged via the `mergeRouters` method, which effectively performs an `Object.assign` of the events object and returns a new `PluvRouter` with the correct types:

    ```ts
    const router = io.mergeRouters(router1, router2);
    ```

## 0.17.3

## 0.17.2

## 0.17.1

## 0.17.0

### Minor Changes

- 507bc00: _BREAKING_: The `authorize` config when calling `createIO` can now also be a function that exposes the platform context.
  This allows accessing the `env` in Cloudflare workers.

    ```ts
    import { createIO } from "@pluv/io";
    import { platformCloudflare } from "@pluv/platform-cloudflare";
    import { z } from "zod";

    const io = createIO({
        authorize: ({ env }) => ({
            required: true,
            secret: env.PLUV_AUTHORIZE_SECRET,
            user: z.object({
                id: z.string(),
                name: z.string(),
            }),
        }),
        platform: platformCloudflare<{ PLUV_AUTHORIZE_SECRET: string }>(),
        // ...
    });
    ```

    This also requires that the platform contexts are passed to `io.createToken`.

    ```ts
    // If using `platformNode`
    await io.createToken({
        req, // This `IncomingMessage` is now required
        room,
        user: {
            id: "user_123",
            name: "john doe",
        },
    });

    // If using `platformCloudflare`
    await io.createToken({
        env, // This env is now required from the handler's fetch function
        room,
        user: {
            id: "user_123",
            name: "john doe",
        },
    });
    ```

## 0.16.3

## 0.16.2

## 0.16.1

## 0.16.0

## 0.15.0

## 0.14.1

## 0.14.0

## 0.13.0

## 0.12.3

## 0.12.2

### Patch Changes

- 259a7da: Bumped dependencies

## 0.12.1

## 0.12.0

## 0.11.1

## 0.11.0

## 0.10.3

## 0.10.2

## 0.10.1

### Patch Changes

- 885835d: remove unnecessary dependency

## 0.10.0

### Minor Changes

- f43f1cc: Change packages to all be versioned together for consistency.

## 0.2.2

### Patch Changes

- 8fba48b: fix including incorrect dependency
- 8997c65: bumped dependencies

## 0.2.1

### Patch Changes

- 8d11672: bumped dependencies to latest

## 0.2.0

### Minor Changes

- bb2886b: allow sending multiple output types (broadcast, self, sync) per event
- ae679a8: updated offline presence to be set when reconnecting to a room

### Patch Changes

- 0dd847e: updated storage to be synced when reconnected to the room

## 0.1.6

### Patch Changes

- 850626e: bumped dependencies

## 0.1.5

### Patch Changes

- 74870ee: bumped dependencies

## 0.1.4

### Patch Changes

- 9516a4e: updated typescript to 5.0
- 7b6da1c: bumped dependencies
- e9c1514: bumped dependencies

## 0.1.3

### Patch Changes

- 8bf62cb: bumped dependencies
- 7e52685: Bumped dependencies
- 8e97fb2: Updated dependencies

## 0.1.2

### Patch Changes

- fe80d7b: added preview disclaimer about breaking changes in the readme

## 0.1.1

### Patch Changes

- 24016e6: Updated dependencies

## 0.1.0

### Minor Changes

- a22f525: Added documentation
