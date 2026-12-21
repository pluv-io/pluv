// oxlint-disable no-shadow
import { createClient } from "@pluv/client";
import { json } from "@pluv/crdt/schema";
import { yjs } from "@pluv/crdt-yjs";
import {
    y,
    type YjsSchemaArray,
    type YjsSchemaMap,
    type YjsSchemaText,
} from "@pluv/crdt-yjs/schema";
import { manageSessions, createIO, type InferIORoom } from "@pluv/io";
import { platformCloudflare } from "@pluv/platform-cloudflare";
import { createBundle } from "@pluv/react";
import { createTreaty } from "@pluv/treaty";
import type { CrdtDocLike, OperatorUser } from "@pluv/types";
import { expectTypeOf } from "expect-type";
import { Map as YMap, Text as YText, type Array as YArray, type Doc as YDoc } from "yjs";
import { z } from "zod";

const user = z.object({
    id: z.string(),
});

const storage = y.schema({
    messages: y.yArray(json.string()),
});

const treaty = createTreaty({
    user,
    presence: z.object({
        cursor: z.nullable(z.object({ x: z.number(), y: z.number() })),
    }),
    storage,
});

const select = treaty.procedure.presence
    .input(z.object({ id: z.string().nullable() }))
    .resolve(({ id }, context) => {
        const { user: sessionUser, presence, json, operator } = context;

        expectTypeOf(sessionUser).toEqualTypeOf<{ id: string }>();
        expectTypeOf(operator).toEqualTypeOf<{
            id: string;
            name: string;
            imageUrl: string | null;
        } | null>();
        expectTypeOf(presence).toEqualTypeOf<{
            readonly cursor: { readonly x: number; readonly y: number } | null;
        }>();
        expectTypeOf(json.messages).toEqualTypeOf<readonly string[]>();
        // @ts-expect-error presence resolvers do not receive storage natives
        const _storage = context.storage;

        return { cursor: id ? { x: 0, y: 0 } : null };
    });

// @ts-expect-error resolve must stay synchronous
treaty.procedure.storage.resolve(async () => undefined);

// @ts-expect-error input must come before prepare
treaty.procedure.storage.prepare(async () => ({})).input(z.object({ text: z.string() }));

const addMessage = treaty.procedure.storage
    .input(z.object({ text: z.string() }))
    .resolve(({ text }, { user: sessionUser, json, presence, operator, storage: docStorage }) => {
        expectTypeOf(sessionUser).toEqualTypeOf<{ id: string }>();
        expectTypeOf(operator).toEqualTypeOf<{
            id: string;
            name: string;
            imageUrl: string | null;
        } | null>();
        expectTypeOf(presence).toEqualTypeOf<{
            readonly cursor: { readonly x: number; readonly y: number } | null;
        }>();
        expectTypeOf(json.messages).toEqualTypeOf<readonly string[]>();
        expectTypeOf(docStorage.messages).toEqualTypeOf<YjsSchemaArray<string, string>>();
        expectTypeOf(docStorage.messages).toExtend<YArray<string>>();
        docStorage.messages satisfies YArray<string>;
        docStorage.messages.push([text]);
        expectTypeOf(docStorage.messages.toJSON()).toEqualTypeOf<string[]>();
        // @ts-expect-error schema arrays only accept string items
        docStorage.messages.push([1]);
        // @ts-expect-error schema array toJSON is string[], not number[]
        const _messageJson: number[] = docStorage.messages.toJSON();
        // @ts-expect-error schema array toJSON items are strings
        docStorage.messages.toJSON()[0]?.toFixed();
    });

const loadMessage = treaty.procedure.storage
    .input(z.object({ text: z.string() }))
    .prepare(async ({ text }, context) => {
        expectTypeOf(context.user).toEqualTypeOf<{ id: string }>();
        expectTypeOf(context.operator).toEqualTypeOf<{
            id: string;
            name: string;
            imageUrl: string | null;
        } | null>();
        expectTypeOf(context.presence).toEqualTypeOf<{
            readonly cursor: { readonly x: number; readonly y: number } | null;
        }>();
        // @ts-expect-error prepare does not receive the document
        const _storage = context.storage;
        // @ts-expect-error prepare does not receive document json
        const _json = context.json;

        return { text };
    })
    .resolve((_input, { storage: docStorage }, loaded) => {
        expectTypeOf(loaded).toEqualTypeOf<{ text: string }>();
        docStorage.messages.push([loaded.text]);
    });

const routedTreaty = treaty.router({
    select,
    addMessage,
    loadMessage,
});

expectTypeOf(routedTreaty._defs.procedures.presence).toHaveProperty("select");
expectTypeOf(routedTreaty._defs.procedures.storage).toHaveProperty("addMessage");
expectTypeOf(routedTreaty._defs.procedures.presence.select.kind).toEqualTypeOf<"presence">();
expectTypeOf(routedTreaty._defs.procedures.storage.addMessage.kind).toEqualTypeOf<"storage">();

const presenceOnlyTreaty = treaty.router({ select });
const storageOnlyTreaty = treaty.router({ addMessage });
const mergedTreaty = presenceOnlyTreaty.mergeRouters(storageOnlyTreaty);

expectTypeOf(mergedTreaty._defs.procedures.presence).toHaveProperty("select");
expectTypeOf(mergedTreaty._defs.procedures.storage).toHaveProperty("addMessage");

const io = createIO()
    .platform(platformCloudflare())
    .config({
        secret: "",
        treaty: routedTreaty,
        context: ({ env, meta, state }) => ({ env, meta, state }),
    });

const testRequest = new Request("https://pluv.io");

void io.createToken({
    env: {},
    request: testRequest,
    room: "test-room",
    user: { id: "ada" },
});
void io.createToken({
    env: {},
    request: testRequest,
    room: "test-room",
    // @ts-expect-error operator tokens are minted with io.server().createToken
    kind: "operator",
    operator: { id: "staff", name: "Ada", email: "ada@pluv.io", imageUrl: null },
});

const router = io.router({
    sendMessage: io.procedure
        .input(
            z.object({
                message: z.string(),
            }),
        )
        .broadcast(({ message }, { user, kind, operator, presence, doc }) => {
            expectTypeOf(user).toEqualTypeOf<{ id: string }>();
            expectTypeOf(kind).toEqualTypeOf<"user" | "operator">();
            expectTypeOf(operator).toEqualTypeOf<{
                id: string;
                name: string;
                imageUrl: string | null;
            } | null>();
            expectTypeOf(presence).toEqualTypeOf<{
                cursor: { x: number; y: number } | null;
            } | null>();
            expectTypeOf(doc.value).toEqualTypeOf<YDoc>();

            return {
                receiveMessage: { message },
            };
        }),
});

type MintOperator = OperatorUser & { email: string };

const ioServer = io.server({
    getInitialStorage: () => null,
    onGetOperator: ({ room, operator }) => {
        expectTypeOf(room).toEqualTypeOf<string>();
        expectTypeOf(operator).toEqualTypeOf(null as unknown as MintOperator);

        return { id: `owner:${operator.id}` };
    },
    router,
    onRoomDestroyed: async ({ context }) => {
        expectTypeOf<typeof context>().toEqualTypeOf<{
            env: {};
            meta: undefined;
            state: DurableObjectState;
        }>();
    },
});

void ioServer.createToken({
    env: {},
    request: testRequest,
    room: "test-room",
    kind: "operator",
    operator: { id: "staff", name: "Ada", email: "ada@pluv.io", imageUrl: null },
});
void ioServer.createToken({
    env: {},
    request: testRequest,
    room: "test-room",
    kind: "operator",
    operator: { id: "staff", name: "Ada", email: "ada@pluv.io", imageUrl: null },
    // @ts-expect-error operator tokens do not accept user
    user: { id: "ada" },
});

const client = createClient<typeof ioServer>().config({
    authEndpoint: () => "",
    treaty: routedTreaty,
    initialStorage: {
        messages: [],
    },
});

expectTypeOf(ioServer._defs.treaty._defs.procedures.presence).toHaveProperty("select");
expectTypeOf(ioServer._defs.treaty._defs.procedures.storage).toHaveProperty("addMessage");
expectTypeOf(client._defs.treaty._defs.procedures.presence).toHaveProperty("select");
expectTypeOf(client._defs.treaty._defs.procedures.storage).toHaveProperty("addMessage");

const room = client.createRoom("test-room", {
    initialStorage: {
        messages: ["hello"],
    },
});

room.subscribe.event.receiveMessage((params) => {
    expectTypeOf<(typeof params)["data"]>().toEqualTypeOf<{ message: string }>();
    expectTypeOf<(typeof params)["data"]>().toBeObject();
    // @ts-expect-error
    expectTypeOf<(typeof params)["data"]>().toEqualTypeOf<{}>();
});
// @ts-expect-error protocol events are not public
room.subscribe.event("$exit", () => {});
room.subscribe.error((error) => {
    expectTypeOf(error.message).toEqualTypeOf<string>();
});

room.subscribe.storage("messages", (messages) => {
    expectTypeOf<typeof messages>().toEqualTypeOf<string[]>();
});

room.subscribe.storage.messages((messages) => {
    expectTypeOf<typeof messages>().toEqualTypeOf<string[]>();
});

room.subscribe.storage((exampleStorage) => {
    expectTypeOf<typeof exampleStorage>().toEqualTypeOf<{ messages: string[] }>();
});

room.subscribe.connection((event) => {
    expectTypeOf<typeof event.authorization.user>().toEqualTypeOf<{ id: string } | null>();
    expectTypeOf<typeof event.authorization.kind>().toEqualTypeOf<"user" | "operator">();
    expectTypeOf<typeof event.authorization.operator>().toEqualTypeOf<{
        id: string;
        name: string;
        imageUrl: string | null;
    } | null>();
});
room.subscribe.myself((myself) => {
    expectTypeOf<typeof myself>().toExtend<{
        data: { id: string };
    } | null>();
    if (myself) {
        expectTypeOf(myself.data).toEqualTypeOf<{ id: string }>();
        // @ts-expect-error connectionId is not a person field
        expectTypeOf(myself.connectionId).toEqualTypeOf<string>();
    }
});
room.subscribe.other("example-user-id", (value) => {
    const exampleUser = value?.data ?? null;

    expectTypeOf<typeof exampleUser>().toEqualTypeOf<{ id: string } | null>();
});
room.subscribe.others((others, event) => {
    expectTypeOf<(typeof others)[number]["data"]>().toEqualTypeOf<{ id: string }>();
    expectTypeOf<(typeof event)["kind"]>().toExtend<
        "sync" | "clear" | "enter" | "leave" | "update"
    >();
});
room.subscribe.roomStats((stats) => {
    expectTypeOf(stats).toEqualTypeOf<{ connectionCount: number; userCount: number }>();
});
expectTypeOf(room.getOther("example-user-id")?.data).toEqualTypeOf<{ id: string } | undefined>();
expectTypeOf(room.getOther("example-user-id")?.kind).toEqualTypeOf<
    "user" | "operator" | undefined
>();
expectTypeOf(room.getOther).toBeCallableWith("example-user-id", { kind: "operator" });
expectTypeOf(room.getOthers).toBeCallableWith({ kinds: ["operator"] });
expectTypeOf(room.getOthers).toBeCallableWith({ kinds: ["user", "operator"] });
expectTypeOf(room.getRoomStats).toBeCallableWith({ kinds: ["user", "operator"] });
expectTypeOf(room.getRoomStats({ kinds: ["user", "operator"] })).toEqualTypeOf<{
    connectionCount: number;
    userCount: number;
}>();
expectTypeOf(room.getMyself()?.kind).toEqualTypeOf<"user" | "operator" | undefined>();
expectTypeOf(room.getOtherByConnectionId("example-connection-id")?.presence).toEqualTypeOf<
    { cursor: { x: number; y: number } | null } | undefined
>();
expectTypeOf(room.getRoomStats()).toEqualTypeOf<{ connectionCount: number; userCount: number }>();
expectTypeOf(room.listUsers).toBeCallableWith();
expectTypeOf(room.listUsers).toBeCallableWith({ kinds: ["user", "operator"] });
declare const listUsersResult: Awaited<ReturnType<typeof room.listUsers>>;
if (listUsersResult.success) {
    expectTypeOf<(typeof listUsersResult.users)[number]["data"]>().toEqualTypeOf<{
        id: string;
    }>();
    expectTypeOf<(typeof listUsersResult.users)[number]["kind"]>().toEqualTypeOf<
        "user" | "operator"
    >();
    expectTypeOf<(typeof listUsersResult.users)[number]["operator"]>().toEqualTypeOf<{
        id: string;
        name: string;
        imageUrl: string | null;
    } | null>();
    expectTypeOf(listUsersResult.pageInfo.endCursor).toEqualTypeOf<{
        kind: "user" | "operator";
        id: string;
    } | null>();
    expectTypeOf(listUsersResult.pageInfo.hasNextPage).toEqualTypeOf<boolean>();
    expectTypeOf(listUsersResult.pageInfo.totalCount).toEqualTypeOf<number>();
} else {
    expectTypeOf(listUsersResult.error.code).toEqualTypeOf<
        "FAILED" | "INVALID_LIMIT" | "NOT_CONNECTED"
    >();
    expectTypeOf(listUsersResult).not.toHaveProperty("users");
}
room.subscribe.event("receiveMessage", (event) => {
    expectTypeOf<(typeof event)["data"]>().toEqualTypeOf<{ message: string }>();
    expectTypeOf<(typeof event)["data"]>().toBeObject();
    // @ts-expect-error
    expectTypeOf<(typeof event)["data"]>().toEqualTypeOf<{}>();
});
room.subscribe.event.receiveMessage((event) => {
    expectTypeOf<(typeof event)["data"]>().toEqualTypeOf<{ message: string }>();
    expectTypeOf<(typeof event)["data"]>().toBeObject();
    // @ts-expect-error
    expectTypeOf<(typeof event)["data"]>().toEqualTypeOf<{}>();
});
room.subscribe.storage("messages", (messages) => {
    expectTypeOf<typeof messages>().toEqualTypeOf<string[]>();
});
room.subscribe.storage.messages((messages) => {
    expectTypeOf<typeof messages>().toEqualTypeOf<string[]>();
});
room.subscribe.myPresence((myPresence) => {
    expectTypeOf<typeof myPresence>().toEqualTypeOf<{
        cursor: { x: number; y: number } | null;
    } | null>();

    // @ts-expect-error
    expectTypeOf<typeof myPresence>().toEqualTypeOf<{
        invalidKey: { x: number; y: number } | null;
    } | null>();

    // @ts-expect-error
    expectTypeOf<typeof myPresence>().toEqualTypeOf<{ cursor: number }>();
});

expectTypeOf(room.getDoc()).toEqualTypeOf<
    CrdtDocLike<
        YDoc,
        {
            messages: YjsSchemaArray<string, string>;
        },
        {
            messages: string[];
        }
    >
>();

expectTypeOf(room.presence).toHaveProperty("select");
expectTypeOf(room.presence).not.toHaveProperty("addMessage");
expectTypeOf(room.storage).toHaveProperty("addMessage");
expectTypeOf(room.storage).not.toHaveProperty("select");

expectTypeOf(room.presence.select).toBeCallableWith({ id: "item" });
expectTypeOf(room.presence.select).toBeCallableWith({ id: null });
expectTypeOf(room.presence.select).parameters.toEqualTypeOf<[{ id: string | null }]>();
expectTypeOf(room.presence.select).returns.toEqualTypeOf<Promise<void>>();
expectTypeOf(room.presence).toBeCallableWith("select", { id: "item" });
expectTypeOf(room.presence).toBeCallableWith("select", { id: null });

expectTypeOf(room.storage.addMessage).toBeCallableWith({ text: "hello" });
expectTypeOf(room.storage.addMessage).parameters.toEqualTypeOf<[{ text: string }]>();
expectTypeOf(room.storage.addMessage).returns.toBeVoid();
expectTypeOf(room.storage.loadMessage).returns.toBeVoid();
expectTypeOf(room.storage("addMessage", { text: "hello" })).toEqualTypeOf<void>();
expectTypeOf(room.storage("loadMessage", { text: "hello" })).toEqualTypeOf<void>();
expectTypeOf(room.storage).toBeCallableWith("addMessage", { text: "world" });

void room.presence.select({ id: "item" });
void room.presence("select", { id: null });
room.storage.addMessage({ text: "hello" });
room.storage("addMessage", { text: "world" });

// @ts-expect-error presence input must match the procedure schema
void room.presence.select({ id: 1 });
// @ts-expect-error presence input does not accept storage fields
void room.presence.select({ text: "hello" });
// @ts-expect-error presence procedures do not take a senderId on the client
void room.presence.select({ id: "item" }, "sender-id");
// @ts-expect-error unknown presence procedure
void room.presence.missing({ id: null });
// @ts-expect-error storage procedure name is not a presence procedure
void room.presence("addMessage", { text: "hello" });
// @ts-expect-error presence procedure name is not a storage procedure
room.storage("select", { id: null });
// @ts-expect-error storage input must match the procedure schema
room.storage.addMessage({ text: 1 });
// @ts-expect-error storage input does not accept presence fields
room.storage.addMessage({ id: "item" });
// @ts-expect-error unknown storage procedure
room.storage.missing({ text: "hello" });

expectTypeOf(room.server.presence.select).toBeCallableWith({ id: "item" });
expectTypeOf(room.server.presence.select).parameters.toEqualTypeOf<[{ id: string | null }]>();
expectTypeOf(room.server.presence.select).returns.toEqualTypeOf<
    Promise<{ cursor: { x: number; y: number } | null } | null>
>();
expectTypeOf(room.server.presence).toBeCallableWith("select", { id: null });
expectTypeOf(room.server.storage.addMessage).toBeCallableWith({ text: "hello" });
expectTypeOf(room.server.storage.addMessage).returns.toEqualTypeOf<Promise<void>>();
expectTypeOf(room.server.storage).toBeCallableWith("addMessage", { text: "world" });

void room.server.presence.select({ id: "item" });
void room.server.storage.addMessage({ text: "hello" });

// @ts-expect-error presence input must match the procedure schema
void room.server.presence.select({ id: 1 });
// @ts-expect-error unknown presence procedure
void room.server.presence.missing({ id: null });
// @ts-expect-error storage input must match the procedure schema
void room.server.storage.addMessage({ text: 1 });
// @ts-expect-error unknown storage procedure
void room.server.storage.missing({ text: "hello" });

declare const ioRoom: InferIORoom<typeof ioServer>;
const sessions = manageSessions(ioRoom);

const hostPresence = sessions.__experimental_presence({ senderId: "sender-id" });
const hostStorage = sessions.__experimental_storage({ senderId: "sender-id" });

expectTypeOf(sessions.__experimental_presence).toBeCallableWith({ senderId: "sender-id" });
expectTypeOf(sessions.__experimental_storage).toBeCallableWith({ senderId: "sender-id" });
expectTypeOf(hostPresence.select).toBeCallableWith({ id: "item" });
expectTypeOf(hostPresence.select).parameters.toEqualTypeOf<[{ id: string | null }]>();
expectTypeOf(hostPresence.select).returns.toEqualTypeOf<
    Promise<{ cursor: { x: number; y: number } | null } | null>
>();
expectTypeOf(hostPresence).toBeCallableWith("select", { id: null });
expectTypeOf(hostStorage.addMessage).toBeCallableWith({ text: "hello" });
expectTypeOf(hostStorage.addMessage).parameters.toEqualTypeOf<[{ text: string }]>();
expectTypeOf(hostStorage.addMessage).returns.toEqualTypeOf<Promise<void>>();
expectTypeOf(hostStorage).toBeCallableWith("addMessage", { text: "world" });

void sessions.__experimental_presence({ senderId: "sender-id" }).select({ id: "item" });
void sessions.__experimental_storage({ senderId: "sender-id" }).addMessage({ text: "hello" });

// @ts-expect-error host invoke requires an actor with senderId
void sessions.__experimental_presence.select({ id: "item" });
// @ts-expect-error host invoke requires an actor with senderId
void sessions.__experimental_storage.addMessage({ text: "hello" });
// @ts-expect-error presence input must match the procedure schema
void sessions.__experimental_presence({ senderId: "sender-id" }).select({ id: 1 });
// @ts-expect-error unknown presence procedure
void sessions.__experimental_presence({ senderId: "sender-id" }).missing({ id: null });
// @ts-expect-error storage input must match the procedure schema
void sessions.__experimental_storage({ senderId: "sender-id" }).addMessage({ text: 1 });
// @ts-expect-error unknown storage procedure
void sessions.__experimental_storage({ senderId: "sender-id" }).missing({ text: "hello" });

const {
    PluvRoomProvider,
    useDoc,
    useOther,
    useOthers,
    usePresence,
    useRoomError,
    useRoomStats,
    useStorage,
    useStorageField,
} = createBundle(client);

useRoomError((error) => {
    expectTypeOf(error.message).toEqualTypeOf<string>();
});

<PluvRoomProvider
    initialPresence={{
        cursor: null,
    }}
    initialStorage={{
        messages: [],
    }}
    room="test-room"
>
    <div />
</PluvRoomProvider>;

<PluvRoomProvider
    initialStorage={{
        // @ts-expect-error extra seed keys are not allowed
        invalidKey: [],
    }}
    room="test-room"
>
    <div />
</PluvRoomProvider>;

const storageMessages = useStorageField("messages");
const presence = usePresence();
const storageCommands = useStorage();

expectTypeOf(presence.select).toBeCallableWith({ id: "item" });
expectTypeOf(presence.select).parameters.toEqualTypeOf<[{ id: string | null }]>();
expectTypeOf(presence).toBeCallableWith("select", { id: null });
expectTypeOf(storageCommands.addMessage).toBeCallableWith({ text: "hello" });
expectTypeOf(storageCommands.addMessage).parameters.toEqualTypeOf<[{ text: string }]>();
expectTypeOf(storageCommands).toBeCallableWith("addMessage", { text: "world" });

void presence.select({ id: "item" });
storageCommands.addMessage({ text: "hello" });

// @ts-expect-error presence input must match the procedure schema
void presence.select({ id: 1 });
// @ts-expect-error storage input must match the procedure schema
storageCommands.addMessage({ text: 1 });
// @ts-expect-error unknown presence procedure
presence.missing({ id: null });
// @ts-expect-error unknown storage procedure
storageCommands.missing({ text: "hello" });
// @ts-expect-error useStorageField keys must be storage fields
useStorageField("missing");

expectTypeOf(useRoomStats()).toEqualTypeOf<{ connectionCount: number; userCount: number }>();
expectTypeOf(useRoomStats((stats) => stats.userCount)).toEqualTypeOf<number>();
expectTypeOf(
    useRoomStats((stats) => stats.userCount, { kinds: ["operator"] }),
).toEqualTypeOf<number>();
expectTypeOf(useOther("example-user-id")?.data).toEqualTypeOf<{ id: string } | undefined>();
expectTypeOf(useOther).toBeCallableWith("example-user-id", (other) => other.kind, {
    kind: "operator",
});
expectTypeOf(useOthers).toBeCallableWith((others) => others, { kinds: ["operator"] });

expectTypeOf(storageMessages[0]).toEqualTypeOf<string[] | null>();
expectTypeOf(storageMessages[1]).toEqualTypeOf<YjsSchemaArray<string, string> | null>();

expectTypeOf(storageMessages).toEqualTypeOf<
    [data: null, sharedType: null] | [data: string[], sharedType: YjsSchemaArray<string, string>]
>();

const { useStorageField: useStorageFieldSuspense } = createBundle(client, { suspense: true });

expectTypeOf(useStorageFieldSuspense("messages")).toEqualTypeOf<
    [data: string[], sharedType: YjsSchemaArray<string, string>]
>();

const [storageMessagesData, storageMessagesSharedType] = storageMessages;

if (storageMessagesSharedType) {
    expectTypeOf(storageMessagesData).toEqualTypeOf<string[]>();
} else {
    expectTypeOf(storageMessagesData).toEqualTypeOf<null>();
}

expectTypeOf(useDoc()).toEqualTypeOf<
    CrdtDocLike<
        YDoc,
        {
            messages: YjsSchemaArray<string, string>;
        },
        {
            messages: string[];
        }
    >
>();

const nestedStorage = y.schema({
    messages: y.yArray(y.yMap(json.string())),
    chats: y.yMap(y.yText()),
});

const nestedTreaty = createTreaty({
    user,
    storage: nestedStorage,
});

nestedTreaty.procedure.storage.resolve((_input, { storage: nestedDocStorage }) => {
    expectTypeOf(nestedDocStorage.messages).toEqualTypeOf<
        YjsSchemaArray<YjsSchemaMap<string, string>, Record<string, string>>
    >();
    expectTypeOf(nestedDocStorage.chats).toEqualTypeOf<YjsSchemaMap<YjsSchemaText, string>>();
    nestedDocStorage.messages satisfies YArray<YMap<string>>;
    nestedDocStorage.chats satisfies YMap<YText>;
    nestedDocStorage.messages.get(0) satisfies YMap<string>;

    const nativeMessage = new YMap<string>([["message", "hello"]]);
    const nativeChat = new YText("hello world");
    nativeMessage satisfies YjsSchemaMap<string, string>;
    nativeChat satisfies YjsSchemaText;
    nestedDocStorage.messages.push([
        yjs.yMap([
            ["message", "hello"],
            ["name", "ada"],
        ]),
    ]);
    nestedDocStorage.messages.push([nativeMessage]);
    nestedDocStorage.chats.set("chat3", yjs.yText("hello world"));
    nestedDocStorage.chats.set("chat4", nativeChat);

    const first = nestedDocStorage.messages.get(0);
    first.set("message", "updated");
    expectTypeOf(first.get("message")).toEqualTypeOf<string | undefined>();
    expectTypeOf(nestedDocStorage.messages.toJSON()).toEqualTypeOf<Record<string, string>[]>();
    expectTypeOf(nestedDocStorage.messages.clone().toJSON()).toEqualTypeOf<
        Record<string, string>[]
    >();
    expectTypeOf(nestedDocStorage.chats.toJSON()).toEqualTypeOf<Record<string, string>>();
    expectTypeOf(nestedDocStorage.chats.clone().toJSON()).toEqualTypeOf<Record<string, string>>();
    nestedDocStorage.messages.observe((event) => {
        expectTypeOf(event.target.toJSON()).toEqualTypeOf<Record<string, string>[]>();
    });
    nestedDocStorage.chats.observe((event) => {
        expectTypeOf(event.target.toJSON()).toEqualTypeOf<Record<string, string>>();
    });
    // @ts-expect-error nested map array toJSON is not number[]
    const _nestedJson: number[] = nestedDocStorage.messages.toJSON();
    // @ts-expect-error cloned nested map array toJSON is not number[]
    const _clonedNestedJson: number[] = nestedDocStorage.messages.clone().toJSON();

    // @ts-expect-error nested maps only accept string values
    first.set("message", 1);
    // @ts-expect-error nested arrays only accept schema maps
    // oxlint-disable-next-line typescript/no-unsafe-class-instance-assignment -- intentional invalid object for the type assertion
    nestedDocStorage.messages.push([{ message: "hello" }]);
    // @ts-expect-error nested chat values must be YText shares
    nestedDocStorage.chats.set("chat5", "plain");
});

expectTypeOf(room.getStorage("messages")).toEqualTypeOf<YjsSchemaArray<string, string> | null>();
const storedMessages = room.getStorage("messages");
if (storedMessages) {
    storedMessages satisfies YArray<string>;
}

const defaultedTreaty = createTreaty({
    user,
    presence: z.object({
        blocknote: z.any().default({}),
        count: z.number(),
    }),
    storage,
});

const defaultedIO = createIO().platform(platformCloudflare()).config({
    secret: "",
    treaty: defaultedTreaty,
});

const defaultedIOServer = defaultedIO.server({
    getInitialStorage: () => null,
});

const defaultedClient = createClient<typeof defaultedIOServer>().config({
    authEndpoint: ({ metadata }) => metadata.authEndpoint,
    metadata: z.object({
        authEndpoint: z.string().default("/api/pluv/authorize"),
    }),
    treaty: defaultedTreaty,
});

const { PluvRoomProvider: DefaultedRoomProvider } = createBundle(defaultedClient);

<DefaultedRoomProvider initialPresence={{ count: 0 }} metadata={{}} room="test-room">
    <div />
</DefaultedRoomProvider>;

defaultedClient.createRoom("test-room", {
    initialPresence: { count: 0 },
});
