# @pluv/io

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

- 16bfe64: Remove `@pluv/platform-pluv` and client event routers. Run the room with `@pluv/platform-node` or `@pluv/platform-cloudflare`. Define events on the server with `io.procedure` and `io.router`. Pass `secret` on `.config()`, and pass `authEndpoint` and `wsEndpoint` on the client.
- 4058575: Drop `@pluv/pubsub-redis` and `io.procedure.sync()`. A live room is not split across Node processes; occupancy, presence, and `listUsers` stay local. `@pluv/persistence-redis` still persists CRDT storage, and `platformNode({ persistence })` no longer takes `pubSub`.
- f978762: Node rooms only accept the socket in `register`. Forward `message`, `close`, and `error` yourself, and attach those listeners before awaiting `register`.

    `ws` drops frames that arrive with no listener. `register` does not return until authorization and storage finish, so a listener added afterward misses anything the client already sent. Calling only `register` accepts the connection and then ignores later messages. Cloudflare already forwards those events from the Durable Object and does not need a new handler.

    ```ts
    // Before
    wsServer.on("connection", async (ws, req) => {
        await room.register(ws, { request: req, token });
    });

    // After
    wsServer.on("connection", async (ws, req) => {
        ws.on("message", async (data) => {
            await room.onMessage(ws)({ data });
        });
        ws.on("close", async (code, reason) => {
            await room.onClose(ws)({ code, reason: reason.toString() });
        });
        ws.on("error", async (error) => {
            await room.onError(ws)({ error, message: error.message });
        });

        await room.register(ws, { request: req, token });
    });
    ```

    `platformNode({ mode })` is removed. `"attached"` and `"detached"` are no longer options.

    ```ts
    // Before
    const io = createIO().platform(platformNode({ mode: "detached" }));

    // After
    const io = createIO().platform(platformNode());
    ```

    `WebSocketRegistrationMode` is removed from `@pluv/io`.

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

- 5cac309: `createRoom` returns the room. Register, broadcast, and socket events go through `manageSessions`.

    ```ts
    // Before
    const room = ioServer.createRoom(roomId);

    ws.on("message", async (data) => {
        await room.onMessage(ws)({ data });
    });
    ws.on("close", async (code, reason) => {
        await room.onClose(ws)({ code, reason: reason.toString() });
    });
    ws.on("error", async (error) => {
        await room.onError(ws)({ error, message: error.message });
    });

    await room.register(ws, { request, token });
    await room.broadcast("sendMessage", { message: "hello" }, senderId);

    // After
    import { manageSessions } from "@pluv/io";

    const room = ioServer.createRoom(roomId);
    const sessions = manageSessions(room);

    ws.on("message", async (data) => {
        await sessions.onMessage(ws)({ data });
    });
    ws.on("close", async (code, reason) => {
        await sessions.onClose(ws)({ code, reason: reason.toString() });
    });
    ws.on("error", async (error) => {
        await sessions.onError(ws)({ error, message: error.message });
    });

    await sessions.register(ws, { request, token });
    await sessions.broadcast("sendMessage", { message: "hello" }, senderId);
    await sessions.__experimental_storage({ senderId }).addMessage({ text: "hello" });
    ```

    Cloudflare still passes `{ env, state }` to `createRoom`. Pass only the room to `manageSessions`.

    Room listeners no longer receive `platform` or `webSocket`. `onRoomMessage` no longer receives `encodedState`, and it does not run for `$ping`, `$getOthers`, `$listUsers`, `$updatePresence`, or `$initializeSession`. A join is `onUserConnected`. The released `onStorageUpdated` lost `kind`, `operator`, and `user` and is now `onStorageSnapshot`. The exported type is `IOStorageSnapshotEvent`. It runs after the room writes the document into server storage: a client seed that persists, or the debounced snapshot. Loading an already stored document does not run it. Read the document from `onStorageSnapshot` and `onStorageDestroyed`.

    ```ts
    // Before
    onUserConnected({ context, encodedState, platform, room, user, webSocket }) {}
    onRoomMessage({ context, encodedState, message, platform, room, user, webSocket }) {}
    onStorageUpdated({ context, encodedState, kind, operator, platform, room, user, webSocket }) {}
    onStorageDestroyed({ context, encodedState, platform, room }) {}

    // After
    onUserConnected({ context, encodedState, kind, operator, room, user }) {}
    onRoomMessage({ context, kind, message, operator, room, user }) {}
    onStorageSnapshot({ context, encodedState, room }) {}
    onStorageDestroyed({ context, encodedState, room }) {}
    ```

    Procedures defined via `io.procedure` no longer receive `platform`, `garbageCollect`, `storageSeeded`, the socket, or the connection list. The caller is `user`, `kind`, and `operator`.

    ```ts
    // Before
    .broadcast(({ message }, { doc, garbageCollect, platform, presence, session, sessions }) => {
        session.user;
        session.webSocket;
    })

    // After
    .broadcast(({ message }, { connectionId, context, doc, kind, operator, presence, room, time, user }) => {
        user;
        presence;
    })
    ```

- 1f6f749: User, presence, metadata, and event inputs all take the same validator libraries:

    - Zod 4.2+
    - ArkType

    The old Zod-like `{ parse, _input }` duck type no longer works.

- b506710: `onStorageEdits` reports document changes. A saved document starts with a base. Later changes are edits.

    If you implement your own persistence, store those edits as well as the document. The Redis and Cloudflare packages already do this.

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

- 37316c7: The `createIO()` instance is available on the server it built.

    ```ts
    const ioServer = io.server();

    ioServer.io;
    ```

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

- 224f0d6: `onStorageEdits` keeps each change until your listener returns and the room has saved the document. The same change can be sent again if the listener throws or the room restarts.

    The Redis and Cloudflare persistence packages keep those changes with the document.

- 986c0b0: Added `sessions.readStorageState()`.

    Use this when your server needs the current storage of a running room. It returns the encoded document, which you can save and later pass to `getInitialStorage`, plus the state vector and the edit `seq` that document covers. The room does not write a snapshot for this call.

- d763a8a: Added `room.server.presence` and `room.server.storage` to call treaty procedures on the server.

    ```ts
    await room.server.presence.select({ id: "item-1" });
    await room.server.storage.addMessage({ text: "hello" });
    ```

    ```ts
    await room.server.presence("select", { id: "item-1" });
    await room.server.storage("addMessage", { text: "hello" });
    ```

- 278fc4d: `onStorageEdits` can now show a truncated preview of the args from a server-run storage procedure.

    When you read a stored edit, you can see which procedure ran and a short copy of what it was called with. A client-local storage call still only has the procedure name. The preview is metadata for reading the edit.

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

- b5d7caf: Surface procedure and size-limit failures to clients as `$error`.

    If a custom event handler threw, or presence/storage exceeded its size limit, the server used to fail silently from the client's point of view. Those errors now arrive on the same `$error` path already used for invalid input.

- d55f1f7: Fix in-memory persistence reporting the wrong user count for a room.

    `getUsersSize` now counts connections in that room instead of how many rooms exist in memory, matching Redis and other persistence backends.

- a521c50: Fix JWT `maxAge` so it is treated as milliseconds (default 60s), and treat invalid/expired tokens as unauthorized instead of throwing during register.

    Room registration also waits for room initialization to finish before accepting the connection, so clients are not registered against a room that is still loading storage.

- d10f401: Remove the unused combined `config.resolver` from procedures.

    Event handlers already run via `broadcast`, `self`, and `sync` individually; the merged resolver was never called at runtime.

- d46b156: Fix socket error-then-close running disconnect twice.

    A connection that errors and then closes no longer broadcasts a second `$exit` or fires `onUserDisconnected` again.

- 38bd287: A host presence call waits for a procedure that is still running.

    The call returns that connection's presence once the update is stored.

- 7d858b0: Keep room broadcasts reliable when one socket fails to send.

    A single dead or erroring connection no longer risks dropping the rest of the fan-out or leaving an unhandled rejection while delivering events to everyone else.

- 267eb86: The hosted `context` callback takes no arguments.

    Read room environment variables from `process.env`. They are on `process.env` before your server module loads. Only strings are copied. Cloudflare still passes `{ env, state }` into its context callback.

    `sessions` is no longer part of the room context passed to `createRoom`.

- 8ca1791: Fix initial presence not being saved on the server.

    Late joiners could see other users with empty/default presence, and later presence patches could drop fields that were only set when the session started.

- b992567: Reconnect clients after a connection goes quiet.

    A socket that missed its ping was closed with a normal close, which the client treats as intentional. The room then stayed disconnected until a reload. Quiet sockets are now closed in a way the client will reconnect.

- ba4ab54: Fail fast on invalid or conflicting custom event names.

    Event names that use `$` (reserved for built-in protocol events) are now rejected wherever you define a router, not only through `io.router()`. Merging two routers that both define the same event also throws instead of keeping whichever was registered last.

- Updated dependencies [4058575]
- Updated dependencies [048d337]
- Updated dependencies [ba6805a]
- Updated dependencies [0ee9d2d]
- Updated dependencies [16bfe64]
- Updated dependencies [d10f401]
- Updated dependencies [4058575]
- Updated dependencies [ba18fd7]
- Updated dependencies [4058575]
- Updated dependencies [67ab7f2]
- Updated dependencies [5b783f1]
- Updated dependencies [b7a9042]
- Updated dependencies [80a5c16]
- Updated dependencies [d763a8a]
- Updated dependencies [8fa4d45]
- Updated dependencies [392a989]
- Updated dependencies [1f6f749]
- Updated dependencies [8cde8bd]
- Updated dependencies [ad09444]
- Updated dependencies [861da09]
    - @pluv/types@6.0.0
    - @pluv/crdt@6.0.0

## 5.2.3

### Patch Changes

- 894370a: Loaded room storage is no longer overwritten when another client joins with `initialStorage`.

    - Persistence and `getInitialStorage` take priority over a client's `initialStorage`. Joining an already-seeded room leaves that storage unchanged.
    - The client's `$initialized` storage echo is ignored, so a local snapshot cannot replace server state after load.
    - Two clients connecting at once only load `getInitialStorage` once. If they both try to seed an empty room, only the first `initialStorage` is applied.
    - Yjs and Loro `toJson()` now return the document's actual contents, including when storage was loaded from an encoded snapshot instead of a schema.

- @pluv/crdt@5.2.3
    - @pluv/types@5.2.3

## 5.2.2

### Patch Changes

- @pluv/crdt@5.2.2
    - @pluv/types@5.2.2

## 5.2.1

### Patch Changes

- 9727ac6: Prevent garbage collection from evicting healthy hibernated WebSockets.

    `IORoom` now uses the platform's latest ping timestamp when finding timed-out connections. This keeps Cloudflare WebSockets alive when their auto-response timestamp is newer than the serialized ping stored before hibernation.

- @pluv/crdt@5.2.1
    - @pluv/types@5.2.1

## 5.2.0

### Patch Changes

- 6b5ee6b: Prevent room teardown from persisting an empty document over saved storage.

    - `IORoom` teardown is now atomic. A second teardown joins the one already in flight instead of re-running it and emitting `onStorageDestroyed` with a document that was already cleared.
    - `IORoom.register` now waits for an in-flight teardown, so a connection arriving mid-teardown re-initializes from storage instead of binding to the cleared document.
    - Added `isDirty()` to `CrdtDocLike`, implemented for the yjs, loro and noop documents. It reports whether a document has ever been written to, and teardown uses it to skip `onStorageDestroyed` for a document that never was. It is not the inverse of `isEmpty()`: deleting all content leaves a document dirty, so emptied storage still persists.
    - Breaking for external `CrdtDocLike` implementations: `isDirty()` is a new required member.

- Updated dependencies [6b5ee6b]
    - @pluv/crdt@5.2.0
    - @pluv/types@5.2.0

## 5.1.2

### Patch Changes

- 4e1c174: Fix `onStorageDestroyed` never firing for rooms hydrated from `getInitialStorage`.

    Storage loaded from `getInitialStorage` was not marked as initialized, and the loaded content made `_wasDocEmptyOnInit` false, which permanently prevented the room from marking storage as initialized later. `onStorageDestroyed` was gated on that flag, so rooms that cold-started with content from an external store could never persist again and the external store kept its original snapshot.

- @pluv/crdt@5.1.2
    - @pluv/types@5.1.2

## 5.1.1

### Patch Changes

- 8ebe119: Avoid stale Yjs docs and racing storage writes.

    - `PluvYjsProvider.doc` now reads the room's current doc instead of snapshotting it in the constructor, so the provider stays valid after destroy/re-init.
    - `$updateStorage` awaits `setStorageState` before continuing, so concurrent updates cannot persist an older snapshot.
    - Cloudflare transactional storage no longer sets `allowConcurrency: true` on storage puts.

- @pluv/crdt@5.1.1
    - @pluv/types@5.1.1

## 5.1.0

### Patch Changes

- @pluv/crdt@5.1.0
    - @pluv/types@5.1.0

## 5.0.4

### Patch Changes

- @pluv/crdt@5.0.4
    - @pluv/types@5.0.4

## 5.0.3

### Patch Changes

- 9cf4662: Fixed `garbageCollect`, `evict`, `evictAll` and `broadcast` resolving before their work finished. Websocket closes, `persistence.deleteUser`, `$exit` broadcasts and pub/sub publishes could still be in flight after awaiting them. If you `await room.garbageCollect()` from a Cloudflare Durable Object alarm handler, that cleanup could be cut short when the isolate is evicted.

    The `$pong` heartbeat reply is now sent before periodic garbage collection, so the newly awaited cleanup cannot delay it past the client's pong timeout.

- 23f608e: Re-export `@pluv/types` symbols (`IOAuthorize`, `CrdtDocFactory`, `InferIOAuthorize`, and related types) from `@pluv/io`, and `CrdtDocFactory` from `@pluv/crdt`, so wrapper packages that emit declarations can import portable types through the public API instead of reaching into `@pluv/types`.

    Upgrade the monorepo to TypeScript 7 for package builds and type tests.

- @pluv/crdt@5.0.3
    - @pluv/types@5.0.3

## 5.0.2

### Patch Changes

- @pluv/crdt@5.0.2
    - @pluv/types@5.0.2

## 5.0.1

### Patch Changes

- @pluv/crdt@5.0.1
    - @pluv/types@5.0.1

## 5.0.0

### Patch Changes

- @pluv/crdt@5.0.0
- @pluv/types@5.0.0

## 4.1.0

### Patch Changes

- @pluv/crdt@4.1.0
- @pluv/types@4.1.0

## 4.0.2

### Patch Changes

- e1913b3: Upgraded internal dependencies
- Updated dependencies [e1913b3]
    - @pluv/types@4.0.2
    - @pluv/crdt@4.0.2

## 4.0.1

### Patch Changes

- @pluv/crdt@4.0.1
- @pluv/types@4.0.1

## 4.0.0

### Major Changes

- df5c39c: Update all packages to be ESM only.
- c142910: ### Breaking Changes

    Updated jose from jose@^5 to jose@^6.

- 07e2a1e: ### Breaking Changes

    This release includes the following breaking changes:
    1. **Removed `onDestroy` handler** (room-level only) - replaced with `onRoomDestroyed` and `onStorageDestroyed`
    2. **Removed `onRoomDeleted` handler** (server-level) - replaced with `onRoomDestroyed` and `onStorageDestroyed`
    3. **Listeners can no longer be configured at room-level** - all listeners must be configured at server-level via `io.server()`
    4. **Event type changes** - `IORoomDestroyedEvent` no longer includes `encodedState`

    #### Remove `onDestroy` and `onRoomDeleted` in favor of `onRoomDestroyed` and `onStorageDestroyed`

    **BREAKING**: Two event handlers have been **removed** in favor of two separate handlers that provide better control over when storage is saved. This is a breaking change that requires code updates.

    **New Handlers:**
    - **`onRoomDestroyed`**: Fires whenever a room is destroyed. This event does NOT include `encodedState` to prevent accidentally saving empty or uninitialized storage data. **Available only at server-level** via `io.server()`.
    - **`onStorageDestroyed`**: Only fires when the storage document is about to be destroyed after it has been initialized via `initializeSession`. This event includes `encodedState` and should be used for saving storage to your database. **Available only at server-level** via `io.server()`.

    **Removed Handlers:**
    - **`onDestroy`** (room-level only, via `createRoom`): **REMOVED**. Use `onRoomDestroyed` and `onStorageDestroyed` instead.
    - **`onRoomDeleted`** (server-level): **REMOVED**. Use `onRoomDestroyed` and `onStorageDestroyed` instead.

    **Migration Guide:**

    **Old (no longer works):**

    ```typescript
    // Room-level onDestroy (removed)
    const room = io.createRoom("room-id", {
        onDestroy: async ({ encodedState, room }) => {
            // This no longer works
            await saveToDatabase(room, encodedState);
        },
    });

    // Server-level onRoomDeleted (removed)
    io.server({
        onRoomDeleted: async ({ encodedState, room }) => {
            // This no longer works
            await saveToDatabase(room, encodedState);
        },
    });
    ```

    **New (recommended approach):**

    ```typescript
    // Server-level handlers (recommended - all listeners are now server-level)
    io.server({
        onRoomDestroyed: async ({ room }) => {
            // Room destroyed - use for cleanup if needed
            await cleanupRoom(room);
        },
        onStorageDestroyed: async ({ encodedState, room }) => {
            // Only fires when storage was initialized via initializeSession
            // Safe to save to database
            await saveToDatabase(room, encodedState);
        },
    });

    // Rooms are created without listener options
    const room = io.createRoom("room-id");
    ```

    #### Type Changes

    **BREAKING**: The following type changes may require TypeScript code updates:
    - **`IORoomDestroyedEvent`** no longer includes `encodedState` (breaking change if you were accessing `encodedState` from this event)
    - **`IORoomListenerEvent`** includes `encodedState: string | null` (used by `onStorageDestroyed`)
    - **All listeners must be configured at the server level** via `io.server()`, not at the room level via `createRoom()` (breaking change - room-level listener configuration is no longer supported)
    - **`CreateRoomOptions`** now correctly requires platform-specific room context properties (e.g., `env` and `state` for Cloudflare) when they are required by the platform, while properly handling optional properties like `meta` (breaking change - TypeScript will now correctly enforce required properties)

### Minor Changes

- 037074e: Migrated build process from tsup to tsdown.

### Patch Changes

- 2eb5def: Bumped dependencies.
- Updated dependencies [2eb5def]
- Updated dependencies [df5c39c]
- Updated dependencies [037074e]
    - @pluv/types@4.0.0
    - @pluv/crdt@4.0.0

## 3.2.2

### Patch Changes

- Updated dependencies [8665dbe]
    - @pluv/types@3.2.2
    - @pluv/crdt@3.2.2

## 3.2.1

### Patch Changes

- @pluv/crdt@3.2.1
- @pluv/types@3.2.1

## 3.2.0

### Minor Changes

- 6d2b257: Support async `context` parameter in `createIO`.

### Patch Changes

- @pluv/crdt@3.2.0
- @pluv/types@3.2.0

## 3.1.7

### Patch Changes

- f1d56d9: Fixed a case where in Cloudflare Durable Objects, the CRDT storage would clear upon hibernation.
    - @pluv/crdt@3.1.7
    - @pluv/types@3.1.7

## 3.1.6

### Patch Changes

- @pluv/crdt@3.1.6
- @pluv/types@3.1.6

## 3.1.5

### Patch Changes

- @pluv/crdt@3.1.5
- @pluv/types@3.1.5

## 3.1.4

### Patch Changes

- @pluv/crdt@3.1.4
- @pluv/types@3.1.4

## 3.1.3

### Patch Changes

- 651a9f8: Fixed applying `getInitialStorage` if the initial storage state is empty.
    - @pluv/crdt@3.1.3
    - @pluv/types@3.1.3

## 3.1.2

### Patch Changes

- 8f138aa: Fixed `getInitialStorage` not being applied.
    - @pluv/crdt@3.1.2
    - @pluv/types@3.1.2

## 3.1.1

### Patch Changes

- 7b719bf: Fixed `PluvIO.server` not requiring input parameters (i.e. was optional) when `createIO` specified `crdt`.
    - @pluv/crdt@3.1.1
    - @pluv/types@3.1.1

## 3.1.0

### Patch Changes

- a40f4dc: Fixed `getInitialStorage` not being required when `crdt` is provided.
    - @pluv/crdt@3.1.0
    - @pluv/types@3.1.0

## 3.0.0

### Patch Changes

- @pluv/crdt@3.0.0
- @pluv/types@3.0.0

## 2.3.1

### Patch Changes

- @pluv/crdt@2.3.1
- @pluv/types@2.3.1

## 2.3.0

### Patch Changes

- @pluv/crdt@2.3.0
- @pluv/types@2.3.0

## 2.2.8

### Patch Changes

- b60ccd8: Fix `PluvServer` fetch config validation.
    - @pluv/crdt@2.2.8
    - @pluv/types@2.2.8

## 2.2.7

### Patch Changes

- ec2717b: Fixed `ioServer.fetch` not receiving the `PluvServer` config.
    - @pluv/crdt@2.2.7
    - @pluv/types@2.2.7

## 2.2.6

### Patch Changes

- @pluv/crdt@2.2.6
- @pluv/types@2.2.6

## 2.2.5

### Patch Changes

- @pluv/crdt@2.2.5
- @pluv/types@2.2.5

## 2.2.4

### Patch Changes

- @pluv/crdt@2.2.4
- @pluv/types@2.2.4

## 2.2.3

### Patch Changes

- @pluv/crdt@2.2.3
- @pluv/types@2.2.3

## 2.2.2

### Patch Changes

- @pluv/crdt@2.2.2
- @pluv/types@2.2.2

## 2.2.1

### Patch Changes

- @pluv/crdt@2.2.1
- @pluv/types@2.2.1

## 2.2.0

### Patch Changes

- cb660cd: Fixed multiple Cloudflare Worker Durable Objects sharing references to the same I/O methods.
    - @pluv/crdt@2.2.0
    - @pluv/types@2.2.0

## 2.1.0

### Patch Changes

- @pluv/crdt@2.1.0
- @pluv/types@2.1.0

## 2.0.2

### Patch Changes

- @pluv/crdt@2.0.2
- @pluv/types@2.0.2

## 2.0.1

### Patch Changes

- @pluv/crdt@2.0.1
- @pluv/types@2.0.1

## 2.0.0

### Patch Changes

- 047a1d8: Moved several internal types to `@pluv/types`.
- Updated dependencies [047a1d8]
    - @pluv/types@2.0.0
    - @pluv/crdt@2.0.0

## 1.0.2

### Patch Changes

- @pluv/crdt@1.0.2
- @pluv/types@1.0.2

## 1.0.1

### Patch Changes

- c583be9: Fixed storage race condition that occurred when 2 users joined a room near simultaneously that would cause users to have mismatched storage states from the server (and thereby preventing updates from properly registering) until the user reconnected.
    - @pluv/crdt@1.0.1
    - @pluv/types@1.0.1

## 1.0.0

### Major Changes

- af94706: pluv.io is now stable and production ready!

    With this v1 release, pluv.io will now follow [semantic versioning](https://semver.org/) with more comprehensive release notes for future changes to the library.

    Checkout the [full documentation here](https://pluv.io/docs/introduction) to get started today!

### Patch Changes

- Updated dependencies [af94706]
    - @pluv/crdt@1.0.0
    - @pluv/types@1.0.0

## 0.44.2

### Patch Changes

- @pluv/crdt@0.44.2
- @pluv/types@0.44.2

## 0.44.1

### Patch Changes

- @pluv/crdt@0.44.1
- @pluv/types@0.44.1

## 0.44.0

### Patch Changes

- @pluv/crdt@0.44.0
- @pluv/types@0.44.0

## 0.43.0

### Minor Changes

- 0063e80: **BREAKING** Added a configurable limit for the max-size (in bytes) for storage (defaulting to 30MB). To unset this limit, you can set this limit to `0` or `null`.

    ```ts
    createIO({
        limits: {
            storageMaxSize: null,
        },
    });
    ```

- 4b0fbb3: **BREAKING** Added the ability to configure the limits for user object size, presence size, and user id length. User id is now defaulted to be limited to 128 characters. To unset this limit, you can set this limit to `0` or `null`.

    ```ts
    // defaults
    createIO(
        platformCloudflare({
            limits: {
                presenceMaxSize: 512,
                storageMaxSize: 31_457_280,
                userIdMaxLength: 128,
                userMaxSize: 512,
            },
        }),
    );
    ```

### Patch Changes

- e60a677: Fix 1 and 2 character long room names not being supported.
- 244a973: Fixed not applying user size limits when calling `PluvIO.authorize` and not allowing it to be overwritten for `platformPluv`.
    - @pluv/crdt@0.43.0
    - @pluv/types@0.43.0

## 0.42.0

### Patch Changes

- cf1529a: Each time garbage collection is run, a sync-state event will be emitted to connected sessions with info of currently connected users.
    - @pluv/crdt@0.42.0
    - @pluv/types@0.42.0

## 0.41.7

### Patch Changes

- @pluv/crdt@0.41.7
- @pluv/types@0.41.7

## 0.41.6

### Patch Changes

- @pluv/crdt@0.41.6
- @pluv/types@0.41.6

## 0.41.5

### Patch Changes

- @pluv/crdt@0.41.5
- @pluv/types@0.41.5

## 0.41.4

### Patch Changes

- @pluv/crdt@0.41.4
- @pluv/types@0.41.4

## 0.41.3

### Patch Changes

- 49051c0: Fix presence keys becoming lost, causing presence objects to be partial and failing schema validation.
    - @pluv/crdt@0.41.3
    - @pluv/types@0.41.3

## 0.41.2

### Patch Changes

- @pluv/crdt@0.41.2
- @pluv/types@0.41.2

## 0.41.1

### Patch Changes

- @pluv/crdt@0.41.1
- @pluv/types@0.41.1

## 0.41.0

### Minor Changes

- 73adf21: **BREAKING** The `user` that is provided to `PluvServer.createToken` is now limited to be at most 512 bytes. If the `user` is any larger, `PluvServer.createToken` will now throw an error.
- f02a430: **BREAKING** Updated the way `user` is stored and read from the websocket, so now `user` is persisted in-memory rather than from persistent storage (improves performance and lowers cost in some cases). This change primarily affects pluv platforms, which are intended for internal use only, and therefore should be mostly non-breaking.
- 0b908b3: **BREAKING** User's presence is now limited to be at most 512 bytes. If the presence is any larger, the `PluvServer` will now throw an error.
- 555b88d: Users can now have multiple simultaneous connections. Previously, if a user tried to open a connection to a room while already being connected to the room, the new connection would be blocked. Now, when the user opens another connection, the new connection will be opened and initialized with their latest presence.

    Users can only have 1 identity and 1 presence, which means that all presence updates will sync across all of that user's connections. This means that even when a user opens multiple connections, they will only appear once in `others`.

### Patch Changes

- 6422f3b: In certain edge-cases, WebSocket connections can silently die in all runtimes, causing connected clients to see the presence of other connections that aren't connected anymore.

    The `IORoom` now automatically garbage collects dead websockets that haven't been pinged in a long time. Garbage collection happens on WebSocket ping/pong messages every 60 seconds.

    However, garbage collection does not automatically happen for Cloudflare Worker Durable Objects using websocket hiberation because ping/pong messages happen outside of the Durable Object's compute. Therefore `IORoom` now provides a method `garbageCollect` that can be called manually to clear any dead websockets whenever the user chooses.

    For example, within a Cloudflare Worker Durable Object, an [alarm](https://developers.cloudflare.com/durable-objects/api/alarms/) can be set to periodically run garbage collection for you:

    ```ts
    import { InferIORoom } from "@pluv/io";

    class RoomDurableObject extends DurableObject {
        private _room: InferIORoom<typeof ioServer>;

        constructor(state: DurableObjectState, env: Env) {
            super(state, env);

            this._room = io.createRoom(state.id.toString(), { env, state });
        }

        // ... WebSocket handlers here

        async fetch(request: Request): Promise<Response> {
            // ... WebSocket validation and pair creation here

            const alarm = await this.ctx.storage.getAlarm();

            // Start running the garbage collection interval
            if (alarm !== null) await this.ctx.storage.setAlarm(Date.now() + 60_000);

            await this._room.register(server, { env: this.env, request });

            // ... Return response
        }

        async alarm(): Promise<void> {
            await this._room.garbageCollect();

            // Garbage collect every 1 minute
            await this.ctx.storage.setAlarm(Date.now() + 60_000);
        }
    }
    ```

- a663c65: Update websocket session connection ids to be deterministic based on the user's id if authorization is configured (i.e. connection id will now just be the user's id with a prefix).
- 555b88d: Added a new field `presence` to the server's event resolver context to view the message sender's currently known presence.
    - @pluv/crdt@0.41.0
    - @pluv/types@0.41.0

## 0.40.2

### Patch Changes

- @pluv/crdt@0.40.2
- @pluv/types@0.40.2

## 0.40.1

### Patch Changes

- @pluv/crdt@0.40.1
- @pluv/types@0.40.1

## 0.40.0

### Patch Changes

- @pluv/crdt@0.40.0
- @pluv/types@0.40.0

## 0.39.1

### Patch Changes

- @pluv/crdt@0.39.1
- @pluv/types@0.39.1

## 0.39.0

### Patch Changes

- fe6e239: Broadcast the quitting user when the server receives an abnormal message event from a session that was marked as having quit.
- 737d508: Fix not always fully running clean-up effects on the `IORoom` after websocket sessions are closed.
    - @pluv/crdt@0.39.0
    - @pluv/types@0.39.0

## 0.38.14

### Patch Changes

- @pluv/crdt@0.38.14
- @pluv/types@0.38.14

## 0.38.13

### Patch Changes

- 809afd3: Fix generic type default for router events.
    - @pluv/crdt@0.38.13
    - @pluv/types@0.38.13

## 0.38.12

### Patch Changes

- @pluv/crdt@0.38.12
- @pluv/types@0.38.12

## 0.38.11

### Patch Changes

- @pluv/crdt@0.38.11
- @pluv/types@0.38.11

## 0.38.10

### Patch Changes

- @pluv/crdt@0.38.10
- @pluv/types@0.38.10

## 0.38.9

### Patch Changes

- @pluv/crdt@0.38.9
- @pluv/types@0.38.9

## 0.38.8

### Patch Changes

- @pluv/crdt@0.38.8
- @pluv/types@0.38.8

## 0.38.7

### Patch Changes

- @pluv/crdt@0.38.7
- @pluv/types@0.38.7

## 0.38.6

### Patch Changes

- @pluv/crdt@0.38.6
- @pluv/types@0.38.6

## 0.38.5

### Patch Changes

- @pluv/crdt@0.38.5
- @pluv/types@0.38.5

## 0.38.4

### Patch Changes

- @pluv/crdt@0.38.4
- @pluv/types@0.38.4

## 0.38.3

### Patch Changes

- 8346273: Disallow the `# @pluv/io character in router event names.
    - @pluv/crdt@0.38.3
    - @pluv/types@0.38.3

## 0.38.2

### Patch Changes

- 039cd64: Require `PluvRouter` event names to be formatted as valid JavaScript variable names.
    - @pluv/crdt@0.38.2
    - @pluv/types@0.38.2

## 0.38.1

### Patch Changes

- @pluv/crdt@0.38.1
- @pluv/types@0.38.1

## 0.38.0

### Minor Changes

- f4ceca3: Updated internal event names to follow a new naming convention.

### Patch Changes

- Updated dependencies [f4ceca3]
    - @pluv/types@0.38.0
    - @pluv/crdt@0.38.0

## 0.37.7

### Patch Changes

- @pluv/crdt@0.37.7
- @pluv/types@0.37.7

## 0.37.6

### Patch Changes

- 3a874f1: Now logs errors to the console when errors on encountered on the `onUserConnected` and `onUserDisconnected` events.
    - @pluv/crdt@0.37.6
    - @pluv/types@0.37.6

## 0.37.5

### Patch Changes

- 9a9ecee: Fixed an issue where hibernated Cloudflare Worker websockets were not updating their last ping timer and causing them to be disconnected after some time.
    - @pluv/crdt@0.37.5
    - @pluv/types@0.37.5

## 0.37.4

### Patch Changes

- @pluv/crdt@0.37.4
- @pluv/types@0.37.4

## 0.37.3

### Patch Changes

- @pluv/crdt@0.37.3
- @pluv/types@0.37.3

## 0.37.2

### Patch Changes

- @pluv/crdt@0.37.2
- @pluv/types@0.37.2

## 0.37.1

### Patch Changes

- @pluv/crdt@0.37.1
- @pluv/types@0.37.1

## 0.37.0

### Patch Changes

- 9b74abb: Improved type inference when calling `PluvIO.server` to not include options that are always undefined (i.e. are not allowed by the specified platform).
    - @pluv/crdt@0.37.0
    - @pluv/types@0.37.0

## 0.36.0

### Patch Changes

- @pluv/crdt@0.36.0
- @pluv/types@0.36.0

## 0.35.4

### Patch Changes

- 5d3a56f: Fix error emitted about `platformCloudflare` not supporting `fetch` when deployed to Cloudflare Workers.
    - @pluv/crdt@0.35.4
    - @pluv/types@0.35.4

## 0.35.3

### Patch Changes

- @pluv/crdt@0.35.3
- @pluv/types@0.35.3

## 0.35.2

### Patch Changes

- 81cb692: Fixed type inference of the `authorize` option in `createIO` when used as a function.
- Updated dependencies [81cb692]
    - @pluv/types@0.35.2
    - @pluv/crdt@0.35.2

## 0.35.1

### Patch Changes

- @pluv/crdt@0.35.1
- @pluv/types@0.35.1

## 0.35.0

### Minor Changes

- c9073ad: **BREAKING**

    Removed the `required` property on the `authorize` config when creating a `PluvIO` instance. When `authorize` is provided, the session will be required to be authorized.

    ```ts
    // Before
    import { z } from "zod";

    const io = createIO({
        // ...
        authorize: {
            // Previously required: true to force all users to authorize
            required: true,
            user: z.object({
                id: z.string(),
                name: z.string(),
            }),
            secret: "sk_...",
        },
        // ...
    });

    // After

    const io = createIO({
        // ...
        authorize: {
            // No more `required` property. Now automatically applied always if
            // `authorize` prop is provided to `createIO`
            user: z.object({
                id: z.string(),
                name: z.string(),
            }),
            secret: "sk_...",
        },
        // ...
    });
    ```

### Patch Changes

- @pluv/crdt@0.35.0
- @pluv/types@0.35.0

## 0.34.1

### Patch Changes

- d639427: Narrow type `EventResolverContext` so that `session` is only null on `sync` event types.
    - @pluv/crdt@0.34.1
    - @pluv/types@0.34.1

## 0.34.0

### Minor Changes

- 70af3b2: Updated `@pluv/io` to have a `handleMode` internally that determines if connections are handled by the `PluvServer` or by the platform itself (i.e. outside of the `PluvServer`). The internals of `@pluv/platform-node` and `@pluv/platform-cloudflare` have been updated with the required changes for this.

### Patch Changes

- 0c920ea: Fix the `onUserDisconnected` event not triggering.
    - @pluv/crdt@0.34.0
    - @pluv/types@0.34.0

## 0.33.0

### Patch Changes

- @pluv/crdt@0.33.0
- @pluv/types@0.33.0

## 0.32.9

### Patch Changes

- @pluv/crdt@0.32.9
- @pluv/types@0.32.9

## 0.32.8

### Patch Changes

- e659f8a: Update `getInitialStorage` so that the context is made available on the `context` event property.

    ```ts
    import { createIO } from "@pluv/io";

    // Before
    const io = createIO({
        getInitialStorage: ({ room, ...context }) => {
            // ...
        },
    });

    // After
    const io = createIO({
        // Context is now an explicit property on the event
        getInitialStorage: ({ room, context }) => {
            // ...
        },
    });
    ```

    - @pluv/crdt@0.32.8
    - @pluv/types@0.32.8

## 0.32.7

### Patch Changes

- @pluv/crdt@0.32.7
- @pluv/types@0.32.7

## 0.32.6

### Patch Changes

- c0956e7: Add `onUserConnected` and `onUserDisconnected` events on `PluvServer`.

    ```ts
    import { createIO } from "@pluv/io";

    const io = createIO({/* ... */});

    const ioServer = io.server({
        // ...
        onUserConnected: (event) => {
            // ...
        },
        onUserDisconnected: (event) => {
            // ...
        },
    });
    ```

    - @pluv/crdt@0.32.6
    - @pluv/types@0.32.6

## 0.32.5

### Patch Changes

- @pluv/crdt@0.32.5
- @pluv/types@0.32.5

## 0.32.4

### Patch Changes

- @pluv/crdt@0.32.4
- @pluv/types@0.32.4

## 0.32.3

### Patch Changes

- bb21274: Added the ability to evict (i.e. close) a connection to a room via `IORoom.evict` and `IORoom.evictAll`.
    - @pluv/crdt@0.32.3
    - @pluv/types@0.32.3

## 0.32.2

### Patch Changes

- 890d45b: Update `onRoomMessage` and `onStorageUpdated` events to include the WebSocket as part of the `event` parameter of those listeners.
    - @pluv/crdt@0.32.2
    - @pluv/types@0.32.2

## 0.32.1

### Patch Changes

- @pluv/crdt@0.32.1
- @pluv/types@0.32.1

## 0.32.0

### Minor Changes

- cde5305: **BREAKING**

    Update `createIO`'s `context` property to allow lazy initialization as a function. The `context` also no-longer contains platform-specific values by default. See example below:

    ```ts
    import { createIO } from "@pluv/io";
    import { platformCloudflare } from "@pluv/platform-cloudflare";
    import { Database } from "./database";

    // Before
    const io = createIO({
        platform: platformCloudflare(),
        context: {
            // Maybe you need to access `env` for Cloudflare, but it's not accessible
            // here
            db: new Database(env.DATABASE_URL),
            // ^ Does not exist

            // Even though it's not specified in this `context`, Cloudflare's
            // env and state values were previously available where context
            // was referenced
        },
    });

    // After
    const io = createIO({
        platform: platformCloudfare(),
        context: ({ env, state }) => ({
            db: new Database(env.DATABASE_URL),
            // ^ Now accessible

            // Now these must be forwarded to use them
            env,
            state,
        }),
    });
    ```

### Patch Changes

- @pluv/crdt@0.32.0
- @pluv/types@0.32.0

## 0.31.0

### Minor Changes

- b3c31d7: **BREAKING**

    Fixed platform context types. This will require additional properties when registering a websocket and creating authorization tokens. See example below:

    ```ts
    // @pluv/platform-node example

    import { platformNode } from "@pluv/platform-node";
    import { createIO } from "@pluv/io";
    import type { IncomingMessage } from "node:http";
    import { z } from "zod";

    const io = createIO({
        // If using a function authorize parameter, `req` is now available as a param
        authorize: ({ req }) => ({
            required: true,
            secret: "MY-CUSTOM-SECRET",
            user: z.object({
                id: z.string(),
            }),
        }),
        platformNode(),
    });

    // Before
    io.createToken({
        room: "my-custom-room",
        user: { id: "abc123" },
    });

    // After
    io.createToken({
        room: "my-custom-room",
        user: { id: "abc123" },

        // Previously not required, but now required
        req: req as IncomingMessage,
    });
    ```

    ```ts
    // @pluv/platform-cloudflare example

    import { platformCloudflare } from "@pluv/platform-cloudflare";
    import { createIO } from "@pluv/io";
    import { z } from "zod";

    const io = createIO({
        // If using a function authorize parameter, `env` and `request` are now available as params
        authorize: ({ env, request }) => ({
            required: true,
            secret: "MY-CUSTOM-SECRET",
            user: z.object({
                id: z.string(),
            }),
        }),
        platformCloudflare(),
    });

    // Before
    io.createToken({
        room: "my-custom-room",
        user: { id: "abc123" },
    });

    // After
    io.createToken({
        room: "my-custom-room",
        user: { id: "abc123" },

        // Previously not required, but now required
        env: env as Env,
        request: request as Request,
    });
    ```

### Patch Changes

- @pluv/crdt@0.31.0
- @pluv/types@0.31.0

## 0.30.2

### Patch Changes

- @pluv/crdt@0.30.2
- @pluv/types@0.30.2

## 0.30.1

### Patch Changes

- b9c3633: Export the `authorize` utility from `@pluv/io`.
    - @pluv/crdt@0.30.1
    - @pluv/types@0.30.1

## 0.30.0

### Patch Changes

- 7246a9e: Added `CrdtLibraryType` so that `@pluv/crdt-yjs` and `@pluv/crdt-loro` export a new property `kind` containing an identifier for the crdt.
    - @pluv/crdt@0.30.0
    - @pluv/types@0.30.0

## 0.29.0

### Patch Changes

- @pluv/crdt@0.29.0
- @pluv/types@0.29.0

## 0.28.0

### Patch Changes

- @pluv/crdt@0.28.0
- @pluv/types@0.28.0

## 0.27.0

### Patch Changes

- 19ed36c: Fixed custom events not properly registering on IORoom.
- e309b0b: Events without a procedure will now automatically be passed-through to connected peers as-if they were broadcast.

    ```tsx
    // backend

    const io = createIO({/* ... */});

    const ioServer = io.server({
        router: io.router({
            sendGreeting: io.procedure
                .input(z.object({ name: z.string() }))
                .broadcast(({ name }) => ({
                    receiveGreeting: { greeting: `Hi, I'm ${name}!` },
                })),
        }),
    });

    // frontend

    const broadcast = useBroadcast();

    // This will be captured in the server procedure and emit receiveGreeting
    broadcast.sendGreeting({ name: "leedavidcs" });

    event.receiveGreeting.useEvent(({ data }) => {
        console.log(data.greeting);
    });

    // This is not captured by any server procedure and will be broadcast to peers as-is

    broadcast.myCustomUncaughtEvent({ randomData: "Hello world!" });

    // This will be be received by all connections, passed as-is from the server
    event.myCustomUncaughtEvent.useEvent(({ data }) => {
        console.log(data.randomData);
    });
    ```

    - @pluv/crdt@0.27.0
    - @pluv/types@0.27.0

## 0.26.0

### Patch Changes

- @pluv/crdt@0.26.0
- @pluv/types@0.26.0

## 0.25.4

### Patch Changes

- 7a9080c: Fix not passing all properties to the platform initialization.
    - @pluv/crdt@0.25.4
    - @pluv/types@0.25.4

## 0.25.3

### Patch Changes

- 50d9b96: Export listener and event types.
    - @pluv/crdt@0.25.3
    - @pluv/types@0.25.3

## 0.25.2

### Patch Changes

- 60a0bf1: Update internal accessor.
    - @pluv/crdt@0.25.2
    - @pluv/types@0.25.2

## 0.25.1

### Patch Changes

- 3925f7c: Update internal accessor.
    - @pluv/crdt@0.25.1
    - @pluv/types@0.25.1

## 0.25.0

### Minor Changes

- 9db06ba: **BREAKING **

    Fixed typos `persistance` to `persistence`.

    This does mean that all properties referencing `persistance` will need to be fixed. Examples below:

    ```bash
    # Re-install @pluv/persistence-redis
    pnpm uninstall @pluv/persistance-redis
    pnpm install @pluv/persistence-redis
    ```

    ```ts
    // Before
    createIO({
        platform: platformNode({
            persistance: new PersistanceRedis(/* ... */),
        }),
    });

    // After
    createIO({
        platform: platformNode({
            persistence: new PersistenceRedis(/* ... */),
        }),
    });
    ```

    `@pluv/persistance-redis` has been deprecated for `@pluv/persistence-redis`.

### Patch Changes

- 4e078ca: Fix IORoom onRoomMessage event triggering on message sent instead of on message received.
- f556d30: Refactored PluvServer and IORoom properties to consolidate internal properties.
    - @pluv/crdt@0.25.0
    - @pluv/types@0.25.0

## 0.24.1

### Patch Changes

- @pluv/crdt@0.24.1
- @pluv/types@0.24.1

## 0.24.0

### Minor Changes

- 6ac8a46: \* Fixed errors thrown when using Cloudflare's websocket hibernation API caused by rooms being re-used between different instances of DurableObjects.
    - Add configurable `onDelete` and `onMessage` event listeners that can be set when rooms are created.

    **BREAKING**
    - Changed `PluvServer.getRoom` to `PluvServer.createRoom`. This means `PluvServer` only handles room creation. Room management must now be handled manually. This mainly affects manually creating rooms with `@pluv/platform-node`, and will likely not affect you if you are either using `createPluvHandler` on any platform, or if you are using `@pluv/platform-cloudflare`.

    ```ts
    // For @pluv/platform-node

    // Before

    import { createIO } from "@pluv/io";

    const io = createIO(/* ... */);
    const ioServer = io.server(/* ... */);

    const roomId = "my-room-id";
    const room = ioServer.getRoom(roomId);

    // After

    import { createIO, type InferIORoom } from "@pluv/io";

    const io = createIO(/* ... */);
    const ioServer = io.server(/* ... */);

    const rooms = new Map<string, InferIORoom<typeof ioServer>>();

    const roomId = "my-room-id";
    const room = ioServer.createRoom(roomId, {
        // Use new onDelete event listener
        onDelete: (event) => {
            rooms.delete(event.room);
        },
    });

    rooms.set(roomId, room);
    ```

- c26986d: Fixed websocket messages getting lost after the Cloudflare Worker Durable Object wakes up from hibernation.

    **BREAKING**

    Updated `onMessage`, `onClose` and `onError` to all return `Promise.void` instead of `void`.

    ```ts
    // Before

    const io = createIO(/* ... */);
    const ioServer = io.server(/* ... */);

    class RoomDurableObject implements DurableObject {
        public webSocketClose(ws: WebSocket, code: number, reason: string): void {
            const handler = this._room.onClose(ws);

            // Previously returned `void`
            handler({ code, reason });
        }

        public webSocketError(ws: WebSocket, error: unknown): void {
            const handler = this._room.onError(ws);
            const eventError = error instanceof Error ? error : new Error("Internal Error");

            // Previously returned `void`
            handler({ error: eventError, message: eventError.message });
        }

        public webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): void {
            const handler = this._room.onMessage(ws);

            // Previously returned `void`
            handler({ data: message });
        }
    }

    // After

    const io = createIO(/* ... */);
    const ioServer = io.server(/* ... */);

    class RoomDurableObject implements DurableObject {
        public async webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
            const handler = this._room.onClose(ws);

            // Handler must now be awaited
            await handler({ code, reason });
        }

        public async webSocketError(ws: WebSocket, error: unknown): Promise<void> {
            const handler = this._room.onError(ws);
            const eventError = error instanceof Error ? error : new Error("Internal Error");

            // Handler must now be awaited
            await handler({ error: eventError, message: eventError.message });
        }

        public async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
            const handler = this._room.onMessage(ws);

            // Handler must now be awaited
            await handler({ data: message });
        }
    }
    ```

### Patch Changes

- @pluv/crdt@0.24.0
- @pluv/types@0.24.0

## 0.23.0

### Minor Changes

- c01b16f: **BREAKING**

    Moved `getInitialStorage`, `onRoomDeleted` and `onStorageUpdated` from `createIO` to `PluvIO.server`.

    ```ts
    import { createIO } from "@pluv/io";

    // Before
    const io = createIO({
        // ...
        getInitialStorage: (event) => {
            // ...
        },
        onRoomDeleted: (event) => {
            // ...
        },
        onStorageUpdated: (event) => {
            // ...
        },
        // ...
    });

    const ioServer = io.server({
        // ...
    });

    // After
    const io = createIO({
        // ...
    });

    const ioServer = io.server({
        // ...
        getInitialStorage: (event) => {
            // ...
        },
        onRoomDeleted: (event) => {
            // ...
        },
        onStorageUpdated: (event) => {
            // ...
        },
        // ...
    });
    ```

    Added a new listener `onRoomMessage` to `PluvIO.server` to listen to events that are sent within a room.

    ```ts
    const ioServer = io.server({
        // ...
        onRoomMessage: (event) => {
            console.log(event.message);
            console.log(event.user);
        },
        // ...
    });
    ```

### Patch Changes

- @pluv/crdt@0.23.0
- @pluv/types@0.23.0

## 0.22.0

### Minor Changes

- 650e577: \* Fix `@pluv/platform-cloudflare` causing frequent disconnects due to incorrect heartbeat handling.
    - Updated default `mode` of `@pluv/platform-cloudflare` back to `"detached"` (i.e. use Cloudflare Worker Hibernation API by default).

### Patch Changes

- @pluv/crdt@0.22.0
- @pluv/types@0.22.0

## 0.21.1

### Patch Changes

- @pluv/crdt@0.21.1
- @pluv/types@0.21.1

## 0.21.0

### Minor Changes

- 307bd44: `@pluv/platform-cloudflare` now supports Cloudflare Worker's WebSocket Hibernation API, and usees it by default.

    To switch back to not using the WebSocket Hibernation API, specify a `mode` of `attached`.

    ```ts
    // With event-listeners directly attached to the websocket on registration (i.e. non-hibernation)
    createIO({
        platform: platformCloudflare({
            mode: "attached",
        }),
    });

    // With event listeners unattached to the websocket during registration (i.e. hibernation)
    createIO({
        platform: platformCloudflare({
            mode: "detached",
        }),
    });
    ```

- 41b15e4: **BREAKING** - Updated `sessions` type in the procedure context from `Map<string, WebSocketSession>` to `readonly WebSocketSession[]`.
- f570c8a: **BREAKING**: The original request object is no longer available in the context of any event resolvers.

    Previously, the request object that was passed into `PluvServer.getRoom` would be made available on the context object of each of the resolvers. This is no-longer a part of the event context, and therefore needs to be omitted from calls to `PluvServer.getRoom`.

    ```ts
    // Before

    // With platform-node
    ioServer.getRoom(websocket, { req, token });

    // With platform-cloudflare
    ioServer.getRoom(websocket, { env, req, token });
    ```

    ```ts
    // Now

    // With platform-node
    ioServer.getRoom(websocket, { req });

    // With platform-cloudflare
    ioServer.getRoom(websocket, { env, req });
    ```

- b98ab6b: Internal updates to platforms (i.e. `@pluv/platform-cloudflare` and `@pluv/platform-node`) to be able to support Cloudflare Worker Websocket Hibernation APIs.
- 4c2228d: **BREAKING**: Require `DurableObjectState` in `ioServer.getRoom`.

    ```ts
    // Before

    // With platform-cloudflare
    ioServer.getRoom(websocket, { env, req });
    ```

    ```ts
    // Now

    // With platform-cloudflare
    ioServer.getRoom(websocket, { env, req, state });
    ```

### Patch Changes

- cc2613e: Moved `sessionId` from being derived in `IORoom` to being derived as a getter in `AbstractWebsocket`.
    - @pluv/crdt@0.21.0
    - @pluv/types@0.21.0

## 0.20.0

### Patch Changes

- Updated dependencies [9492085]
    - @pluv/crdt@0.20.0
    - @pluv/types@0.20.0

## 0.19.0

### Patch Changes

- @pluv/crdt@0.19.0
- @pluv/types@0.19.0

## 0.18.0

### Minor Changes

- 428c21c: Added broadcast proxy as a new way to broadcast events to a room.

    ```tsx
    // backend

    const io = createIO({/* ... */});

    const router = io.router({
        SEND_MESSAGE: io.procedure
            .input(z.object({ message: z.string() }))
            .broadcast(({ message }) => ({ RECEIVE_MESSAGE: { message } })),
    });

    const ioServer = io.server({ router });

    const room = ioServer.getRoom("MY_EXAMPLE_ROOM");

    // Both of the examples below are equivalent.

    room.broadcast("SEND_MESSAGE", { message: "Hello world~!" });

    room.broadcast.SEND_MESSAGE({ message: "Hello world~!" });
    ```

- 329dbcd: Narrowed types for `user` within the session object of an event resolver.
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

### Patch Changes

- Updated dependencies [99b5ca9]
    - @pluv/types@0.18.0
    - @pluv/crdt@0.18.0

## 0.17.3

### Patch Changes

- @pluv/crdt@0.17.3
- @pluv/types@0.17.3

## 0.17.2

### Patch Changes

- @pluv/crdt@0.17.2
- @pluv/types@0.17.2

## 0.17.1

### Patch Changes

- @pluv/crdt@0.17.1
- @pluv/types@0.17.1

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

### Patch Changes

- Updated dependencies [507bc00]
    - @pluv/types@0.17.0
    - @pluv/crdt@0.17.0

## 0.16.3

### Patch Changes

- 0bf0934: Moved exposed `@pluv/io` version on the `PluvIO` instance as a property.
    - @pluv/crdt@0.16.3
    - @pluv/types@0.16.3

## 0.16.2

### Patch Changes

- 06f572d: Export the downloaded version of `@pluv/io`.
    - @pluv/crdt@0.16.2
    - @pluv/types@0.16.2

## 0.16.1

### Patch Changes

- cd05d96: Updated outdated README
    - @pluv/crdt@0.16.1
    - @pluv/types@0.16.1

## 0.16.0

### Minor Changes

- 4280220: ## Breaking Changes
    - Storage types are now kept on the root of the document.
        - Previously, `@pluv/crdt-yjs` kept all shared-types on a hidden Yjs Map called `storage` on the root of the Yjs Doc. Now all shared-types are kept on the root of the Yjs Doc instead. This behavior should be more in-line with how shared-types are documented to be used from Yjs.
    - `@pluv/client` and `@pluv/react` no-longer re-export `@pluv/crdt-yjs`. This package will now need to be installed separately.

        ```bash
        # if installing @pluv/client
        npm install @pluv/client @pluv/crdt-yjs
        # if installing @pluv/react
        npm install @pluv/react @pluv/crdt-yjs
        ```

        ```ts
        // Before:
        import { createClient, y } from "@pluv/client";
        // After:
        import { createClient } from "@pluv/client";
        import { yjs } from "@pluv/crdt-yjs"; // y renamed to yjs
        ```

    - The `y` import has been renamed to `yjs`.
        ```ts
        // Before:
        import { y } from "@pluv/crdt-yjs";
        // After:
        import { yjs } from "@pluv/crdt-yjs";
        ```
    - `@pluv/crdt-yjs` functions no-longer return Yjs shared-types directly, but instead return an `AbstractCrdtType` from `@pluv/crdt` (new package). This also affects methods that return storage shared types in both `@pluv/client` and `@pluv/react` from functions like `PluvRoom.getStorage` and `PluvRoom.useStorage`.

        ```ts
        // Before:
        import { y } from "@pluv/crdt-yjs";
        import type { Array as YArray, Map as YMap } from "yjs";

        const array: YArray<YMap<{ message: string }>> = y.array([y.object({ message: "Hello" })]);

        array.push([y.object({ message: "World!" })]);

        // After:
        import type { CrdtYjsArray, CrdtYjsObject } from "@pluv/crdt-yjs";
        import { yjs } from "@pluv/crdt-yjs";
        import type { Array as YArray } from "yjs";

        const array: CrdtYjsArray<CrdtYjsObject<{ message: string }>> = yjs.array([
            yjs.object({ message: "Hello" }),
        ]);

        array.push(yjs.object({ message: "World!" }));

        // use .value to get the underlying yjs type
        const yarray: YArray<YMap<{ message: string }>> = array.value;
        ```

    - `initialStorage` must now use the `doc` function from `@pluv/crdt-yjs` to be defined. This also affects `@pluv/react`.

        ```ts
        // Before:
        import { createClient, y } from "@pluv/client";

        const client = createClient({/* ... */});

        client.createRoom({
            // ...
            initialStorage: () => ({
                messages: y.array([y.object({ message: "Hello world!" })]),
            }),
        });

        // After:
        import { createClient } from "@pluv/client";
        // This is now imported separately
        import { yjs } from "@pluv/crdt-yjs";

        const client = createClient({/* ... */});

        client.createRoom({
            // ...
            initialStorage: yjs.doc(() => ({
                messages: yjs.array([yjs.object({ message: "Hello world!" })]),
            })),
        });
        ```

    - `@pluv/client` can now instead use [loro](https://github.com/loro-dev/loro) instead of [yjs](https://github.com/yjs/yjs).
        ```bash
        npm install @pluv/client @pluv/crdt-loro loro-crdt
        ```
    - If you are using storage features with pluv, `@pluv/io` must now specify which crdt library (i.e. `@pluv/crdt-yjs` or `@pluv/crdt-loro`) it is meant to use.

        ```ts
        import { loro } from "@pluv/crdt-loro";
        import { yjs } from "@pluv/crdt-yjs";
        import { createIO } from "@pluv/io";

        const io = createIO({
            // ...
            // If using loro
            crdt: loro,
            // If using yjs
            crdt: yjs,
        });
        ```

    - `PluvRoom.getDoc()` from `@pluv/client` no-longer returns the Yjs Doc instance, but rather a `AbstractCrdtDoc` instance from `@pluv/crdt`. This also affects the hook from `@pluv/react`.

        ```ts
        // Before:
        import { Doc as YDoc } from "yjs";

        const room: PluvRoom = client.createRoom({/* ... */});

        const doc: YDoc = room.getDoc();

        // After:
        import { CrdtYjsDoc } from "@pluv/crdt-yjs";
        import { Doc as YDoc } from "yjs";

        const room: PluvRoom = client.createRoom({/* ... */});

        const doc: CrdtYjsDoc<any> = room.getDoc();
        const ydoc: YDoc = doc.value;
        ```

    - `@pluv/client` and `@pluv/react` now may return `null` when retrieving storage while storage is being initialized.

        ```ts
        const sharedType = room.getStorage("messages"); // This may be null

        const [data, sharedType] = useStorage("messages"); // data and sharedType may both be null
        ```

### Patch Changes

- @pluv/crdt@0.16.0
- @pluv/types@0.16.0

## 0.15.0

### Patch Changes

- @pluv/crdt-yjs@0.15.0
- @pluv/types@0.15.0

## 0.14.1

### Patch Changes

- @pluv/crdt-yjs@0.14.1
- @pluv/types@0.14.1

## 0.14.0

### Patch Changes

- @pluv/crdt-yjs@0.14.0
- @pluv/types@0.14.0

## 0.13.0

### Patch Changes

- @pluv/crdt-yjs@0.13.0
- @pluv/types@0.13.0

## 0.12.3

### Patch Changes

- da9f600: Upgraded dependencies
- Updated dependencies [da9f600]
    - @pluv/crdt-yjs@0.12.3
    - @pluv/types@0.12.3

## 0.12.2

### Patch Changes

- 259a7da: Bumped dependencies

## 0.12.1

### Patch Changes

- @pluv/crdt-yjs@0.12.1
- @pluv/types@0.12.1

## 0.12.0

### Patch Changes

- Updated dependencies [436040b]
    - @pluv/crdt-yjs@0.12.0
    - @pluv/types@0.12.0

## 0.11.1

### Patch Changes

- 74b3061: Bumped minor and patch dependencies.
- Updated dependencies [74b3061]
    - @pluv/crdt-yjs@0.11.1
    - @pluv/types@0.11.1

## 0.11.0

### Minor Changes

- b538f5c: Exported class PluvIO from @pluv/io.

### Patch Changes

- @pluv/crdt-yjs@0.11.0
- @pluv/types@0.11.0

## 0.10.3

### Patch Changes

- a7d3ad1: Exposed context and getInitialProps from @pluv/io.
    - @pluv/crdt-yjs@0.10.3
    - @pluv/types@0.10.3

## 0.10.2

### Patch Changes

- 3deee13: Expose type AbstractPlatformConfig from @pluv/io.
    - @pluv/crdt-yjs@0.10.2
    - @pluv/types@0.10.2

## 0.10.1

### Patch Changes

- 0eeb67c: Passed through sessionId and userId into platform websockets.
- 885835d: remove unnecessary dependency
- Updated dependencies [885835d]
    - @pluv/crdt-yjs@0.10.1
    - @pluv/types@0.10.1

## 0.10.0

### Minor Changes

- f43f1cc: Change packages to all be versioned together for consistency.

### Patch Changes

- Updated dependencies [f43f1cc]
    - @pluv/crdt-yjs@0.10.0
    - @pluv/types@0.10.0

## 0.7.2

### Patch Changes

- Updated dependencies [f4317ba]
    - @pluv/crdt-yjs@0.4.2

## 0.7.1

### Patch Changes

- 8fba48b: fix including incorrect dependency
- 8997c65: bumped dependencies
- Updated dependencies [8fba48b]
- Updated dependencies [8997c65]
    - @pluv/crdt-yjs@0.4.1
    - @pluv/types@0.2.2

## 0.7.0

### Minor Changes

- 829d31b: Added support for defining persistant frontend storage for rooms via a new `addons` option on rooms.

    This also introduces the first new addon `@pluv/addon-indexeddb`, which is more-or-less the equivalent to `y-indexeddb` which you can install like so:

    ```
    npm install @pluv/addon-indexeddb
    ```

    To use this new addon, simply pass it to options when creating a room:

    ```ts
    import { addonIndexedDB } from "@pluv/addon-indexeddb";
    import { createClient } from "@pluv/client";

    const client = createClient({
        // ...
    });

    const room = client.createRoom("my-new-room", {
        addons: [
            // Define your addons in an array like so
            addonIndexedDB(),
        ],
    });
    ```

    Or when using `@pluv/react`:

    ```ts
    const PluvRoom = createRoomBundle({
        // ...
        addons: [
            // Define your addons in an array like so
            addonIndexedDB(),
        ],
    });
    ```

### Patch Changes

- 8d11672: bumped dependencies to latest
- Updated dependencies [8d11672]
- Updated dependencies [829d31b]
    - @pluv/crdt-yjs@0.4.0
    - @pluv/types@0.2.1

## 0.6.0

### Minor Changes

- 2e7cbfa: Updated createIO config option `initialStorage` to be renamed to `getInitialStorage` and updated the params to use an object that includes platform parameters.

    Previously:

    ```ts
    createIO({
        initialStorage(room: string): Promise<string> => {
            // ...
        },
    });
    ```

    Now:

    ```ts
    createIO({
        platform: platformCloudflare<Env>(),
        getInitialStorage({
            // If you're using Cloudflare, this is the Cloudflare env parameter
            env,
            // The name of the room
            room,
        }): Promise<string> => {
            // ...
        },
    });
    ```

## 0.5.0

### Minor Changes

- ae4e1f1: added platform-specific contexts to expose env in cloudflare and req in node.js

## 0.4.2

### Patch Changes

- 8917309: fixed PluvIO listeners onRoomDeleted and onStorageUpdated not working when additional events were added

## 0.4.1

### Patch Changes

- b85a232: bumped dependencies
- Updated dependencies [b85a232]
    - @pluv/crdt-yjs@0.3.8
    - @pluv/types@0.2.0

## 0.4.0

### Minor Changes

- bb2886b: allow sending multiple output types (broadcast, self, sync) per event
- ae679a8: updated offline presence to be set when reconnecting to a room

### Patch Changes

- 41943cf: bumped dependencies
- 0dd847e: updated storage to be synced when reconnected to the room
- 3518a83: bumped dependencies
- Updated dependencies [0dd847e]
- Updated dependencies [bb2886b]
- Updated dependencies [ae679a8]
- Updated dependencies [3518a83]
    - @pluv/crdt-yjs@0.3.7
    - @pluv/types@0.2.0

## 0.3.9

### Patch Changes

- abb3622: fixed @pluv/io yjs doc becoming unresponsive when the last user leaves on a cloudflare worker

## 0.3.8

### Patch Changes

- bcf1c3e: purge empty rooms before joining a new room

## 0.3.7

### Patch Changes

- ecc4040: added ability to set debug when room is created

## 0.3.6

### Patch Changes

- a7e2980: deleted links to docs that were removed

## 0.3.5

### Patch Changes

- 78fd644: updated readmes with links to the documentation website
- Updated dependencies [78fd644]
    - @pluv/crdt-yjs@0.3.6

## 0.3.4

### Patch Changes

- 850626e: bumped dependencies
- Updated dependencies [850626e]
    - @pluv/crdt-yjs@0.3.5
    - @pluv/types@0.1.6

## 0.3.3

### Patch Changes

- 77069a1: replaced chalk for kleur
    - @pluv/crdt-yjs@0.3.4
    - @pluv/types@0.1.5

## 0.3.2

### Patch Changes

- 9ae251d: bumped dependencies
- Updated dependencies [9ae251d]
    - @pluv/crdt-yjs@0.3.4

## 0.3.1

### Patch Changes

- 74870ee: bumped dependencies
- Updated dependencies [74870ee]
    - @pluv/crdt-yjs@0.3.3
    - @pluv/types@0.1.5

## 0.3.0

### Minor Changes

- c5567f1: renamed IORoom.room to IORoom.id
- c5567f1: updated IORoom.broadcast to have the same function signature as PluvRoom.broadcast

### Patch Changes

- @pluv/crdt-yjs@0.3.2
- @pluv/types@0.1.4

## 0.2.6

### Patch Changes

- 9516a4e: updated typescript to 5.0
- 7b6da1c: bumped dependencies
- e9c1514: bumped dependencies
- 9d1829c: chore: bumped dependencies
- Updated dependencies [9516a4e]
- Updated dependencies [7b6da1c]
- Updated dependencies [e9c1514]
- Updated dependencies [9d1829c]
    - @pluv/crdt-yjs@0.3.2
    - @pluv/types@0.1.4

## 0.2.5

### Patch Changes

- 161e00e: fixed links to other pluv packages in readmes
- f6c0e65: bumped dependencies
- Updated dependencies [161e00e]
- Updated dependencies [f6c0e65]
    - @pluv/crdt-yjs@0.3.1
    - @pluv/types@0.1.3

## 0.2.4

### Patch Changes

- 8bf62cb: bumped dependencies
- 7e52685: Bumped dependencies
- 3b7b17a: docs: corrected readme typos
- b1cb325: Updated dependencies
- 8e97fb2: Updated dependencies
- Updated dependencies [8bf62cb]
- Updated dependencies [7e52685]
- Updated dependencies [b1cb325]
- Updated dependencies [327a6ef]
- Updated dependencies [8e97fb2]
    - @pluv/crdt-yjs@0.3.0
    - @pluv/types@0.1.3

## 0.2.3

### Patch Changes

- 95b5ef8: breaking: update PluvRoom.broadcast api
- e23fbbe: update demo gif in README
- Updated dependencies [6858682]
    - @pluv/crdt-yjs@0.2.0
    - @pluv/types@0.1.2

## 0.2.2

### Patch Changes

- fe80d7b: added preview disclaimer about breaking changes in the readme
- Updated dependencies [fe80d7b]
    - @pluv/crdt-yjs@0.1.3
    - @pluv/types@0.1.2

## 0.2.1

### Patch Changes

- b45d642: Fixed links on README
- 203dfee: Updated README
- Updated dependencies [b45d642]
    - @pluv/crdt-yjs@0.1.2

## 0.2.0

### Minor Changes

- 23a7382: Added `initialStorage` param to `createIO` to set initialStorage state of room.
- 39271d4: Added support for IORoom listeners to get current storage state.

### Patch Changes

- 24016e6: Updated dependencies
- Updated dependencies [24016e6]
    - @pluv/crdt-yjs@0.1.1
    - @pluv/types@0.1.1

## 0.1.0

### Minor Changes

- a22f525: Added documentation

### Patch Changes

- Updated dependencies [a22f525]
    - @pluv/crdt-yjs@0.1.0
    - @pluv/types@0.1.0
