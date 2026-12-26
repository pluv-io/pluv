import { createClient } from "@pluv/client";
import { json } from "@pluv/crdt/schema";
import { loro } from "@pluv/crdt-loro";
import {
    l,
    type InferLoroJson,
    type InferLoroStorage,
    type LoroSchemaList,
    type LoroSchemaMap,
    type LoroSchemaMovableList,
    type LoroSchemaText,
    type LoroSchemaTree,
} from "@pluv/crdt-loro/schema";
import { createIO } from "@pluv/io";
import { platformCloudflare } from "@pluv/platform-cloudflare";
import { createBundle } from "@pluv/react";
import { createTreaty } from "@pluv/treaty";
import { expectTypeOf } from "expect-type";
import { LoroCounter, LoroList, LoroMap, LoroMovableList, LoroText, LoroTree } from "loro-crdt";
import { z } from "zod";

const storage = l.schema({
    groceries: l.loroList(json.string()),
    counts: l.loroList(json.number()),
    profiles: l.loroList(
        json.object({
            id: json.string(),
            name: json.string(),
        }),
    ),
    messages: l.loroList(
        l.loroMap({
            message: json.string(),
            name: json.string(),
        }),
    ),
    nestedLists: l.loroList(l.loroList(json.string())),
    mixed: l.loroList(json.$union([json.string(), l.loroMap(json.record(json.number()))])),
    chats: l.loroMap(json.record(l.loroText())),
    meta: l.loroMap(json.record(json.string())),
    nestedMaps: l.loroMap(json.record(l.loroMap(json.record(json.number())))),
    title: l.loroText(),
    todos: l.loroMovableList(json.string()),
    score: l.loroCounter(),
    tree: l.loroTree(),
});

type Storage = InferLoroStorage<typeof storage>;
type StorageJson = InferLoroJson<typeof storage>;
type Profile = Storage["profiles"] extends LoroSchemaList<infer TItem, unknown> ? TItem : never;
type MessageMap = LoroSchemaMap<
    { message: string; name: string },
    { message: string; name: string }
>;

expectTypeOf<Storage["groceries"]>().toEqualTypeOf<LoroSchemaList<string, string>>();
expectTypeOf<Storage["counts"]>().toEqualTypeOf<LoroSchemaList<number, number>>();
expectTypeOf<Storage["messages"]>().toEqualTypeOf<
    LoroSchemaList<MessageMap, { message: string; name: string }>
>();
expectTypeOf<Storage["nestedLists"]>().toEqualTypeOf<
    LoroSchemaList<LoroSchemaList<string, string>, string[]>
>();
expectTypeOf<Storage["mixed"]>().toEqualTypeOf<
    LoroSchemaList<
        string | LoroSchemaMap<Record<string, number>, Record<string, number>>,
        string | Record<string, number>
    >
>();
expectTypeOf<Storage["chats"]>().toEqualTypeOf<
    LoroSchemaMap<Record<string, LoroSchemaText>, Record<string, string>>
>();
expectTypeOf<Storage["meta"]>().toEqualTypeOf<
    LoroSchemaMap<Record<string, string>, Record<string, string>>
>();
expectTypeOf<Storage["nestedMaps"]>().toEqualTypeOf<
    LoroSchemaMap<
        Record<string, LoroSchemaMap<Record<string, number>, Record<string, number>>>,
        Record<string, Record<string, number>>
    >
>();
expectTypeOf<Storage["title"]>().toEqualTypeOf<LoroSchemaText>();
expectTypeOf<Storage["todos"]>().toEqualTypeOf<LoroSchemaMovableList<string, string>>();
expectTypeOf<Storage["score"]>().toEqualTypeOf<LoroCounter>();
expectTypeOf<Storage["tree"]>().toEqualTypeOf<LoroSchemaTree>();
expectTypeOf<Profile>().toExtend<{ id: string; name: string }>();

const treaty = createTreaty({
    user: z.object({ id: z.string() }),
    storage,
});

treaty.procedure.storage.resolve((_input, { storage: docStorage }) => {
    expectTypeOf(docStorage).toEqualTypeOf<Storage>();

    expectTypeOf(docStorage.groceries).toExtend<LoroList<string>>();
    expectTypeOf(docStorage.meta).toExtend<LoroMap<Record<string, string>>>();
    expectTypeOf(docStorage.title).toExtend<LoroText>();
    expectTypeOf(docStorage.todos).toExtend<LoroMovableList<string>>();
    expectTypeOf(docStorage.tree).toExtend<LoroTree>();
    docStorage.groceries satisfies LoroList<string>;
    docStorage.meta satisfies LoroMap<Record<string, string>>;
    docStorage.title satisfies LoroText;
    docStorage.messages satisfies LoroList<LoroMap<{ message: string; name: string }>>;
    docStorage.chats satisfies LoroMap<Record<string, LoroText>>;
    docStorage.todos satisfies LoroMovableList<string>;
    docStorage.score satisfies LoroCounter;
    docStorage.tree satisfies LoroTree;

    docStorage.groceries.push("milk");
    docStorage.groceries.insert(0, "eggs");
    expectTypeOf(docStorage.groceries.get(0)).toEqualTypeOf<string>();
    expectTypeOf(docStorage.groceries.toArray()).toEqualTypeOf<string[]>();
    expectTypeOf(docStorage.groceries.toJSON()).toEqualTypeOf<string[]>();
    expectTypeOf(docStorage.groceries.getAttached()).toEqualTypeOf<
        LoroSchemaList<string, string> | undefined
    >();
    // @ts-expect-error schema list toJSON is string[], not number[]
    const _groceryJson: number[] = docStorage.groceries.toJSON();
    // @ts-expect-error schema list toJSON items are strings
    docStorage.groceries.toJSON()[0]?.toFixed();

    docStorage.counts.push(1);
    expectTypeOf(docStorage.counts.get(0)).toEqualTypeOf<number>();
    expectTypeOf(docStorage.counts.toJSON()).toEqualTypeOf<number[]>();

    docStorage.profiles.push({ id: "1", name: "ada" });
    expectTypeOf(docStorage.profiles.get(0).id).toEqualTypeOf<string>();
    expectTypeOf(docStorage.profiles.get(0).name).toEqualTypeOf<string>();
    expectTypeOf(docStorage.profiles.toJSON()[0]).toExtend<Profile | undefined>();

    const nativeMessage = loro.loroMap({ message: "hello", name: "ada" });
    const helperMessage = loro.loroMap({
        message: "hello",
        name: "ada",
    });
    nativeMessage satisfies MessageMap;
    helperMessage satisfies MessageMap;
    expectTypeOf(nativeMessage).toExtend<MessageMap>();
    expectTypeOf(helperMessage).toExtend<MessageMap>();
    docStorage.messages.pushContainer(helperMessage);
    docStorage.messages.pushContainer(nativeMessage);
    docStorage.messages.insertContainer(0, nativeMessage);
    const message = docStorage.messages.get(0);
    message satisfies LoroMap<{ message: string; name: string }>;
    message.set("message", "updated");
    expectTypeOf(message.get("message")).toEqualTypeOf<string>();
    expectTypeOf(message.get("name")).toEqualTypeOf<string>();
    expectTypeOf(message.toJSON()).toEqualTypeOf<{ message: string; name: string }>();
    expectTypeOf(message.keys()).toEqualTypeOf<Array<"message" | "name">>();
    expectTypeOf(docStorage.messages.toJSON()).toEqualTypeOf<{ message: string; name: string }[]>();
    // @ts-expect-error closed maps reject unknown keys
    message.get("missing");
    // @ts-expect-error closed maps reject unknown keys
    message.set("role", "admin");

    const helperList = loro.loroList(["a"]);
    const nativeList = new LoroList<string>();
    helperList satisfies LoroSchemaList<string, string>;
    nativeList satisfies LoroSchemaList<string, string>;
    expectTypeOf(helperList).toExtend<LoroSchemaList<string, string>>();
    expectTypeOf(nativeList).toExtend<LoroSchemaList<string, string>>();
    nativeList.push("b");
    docStorage.nestedLists.pushContainer(helperList);
    docStorage.nestedLists.pushContainer(nativeList);
    const nestedList = docStorage.nestedLists.get(0);
    nestedList.push("c");
    expectTypeOf(nestedList.get(0)).toEqualTypeOf<string>();
    expectTypeOf(docStorage.nestedLists.toJSON()).toEqualTypeOf<string[][]>();

    docStorage.mixed.push("plain");
    docStorage.mixed.pushContainer(loro.loroMap([["n", 1]]));
    const mixedItem = docStorage.mixed.get(0);
    expectTypeOf(mixedItem).toEqualTypeOf<
        string | LoroSchemaMap<Record<string, number>, Record<string, number>>
    >();
    if (typeof mixedItem !== "string") {
        mixedItem.set("n", 2);
        expectTypeOf(mixedItem.get("n")).toEqualTypeOf<number>();
        // @ts-expect-error mixed map values are numbers
        mixedItem.set("n", "no");
    }

    const helperChat = loro.loroText("hello");
    const nativeChat = new LoroText();
    nativeChat.insert(0, "world");
    helperChat satisfies LoroSchemaText;
    nativeChat satisfies LoroSchemaText;
    expectTypeOf(helperChat).toExtend<LoroSchemaText>();
    expectTypeOf(nativeChat).toExtend<LoroSchemaText>();
    docStorage.chats.setContainer("chat1", helperChat);
    docStorage.chats.setContainer("chat2", nativeChat);
    const chat = docStorage.chats.get("chat1");
    expectTypeOf(chat).toEqualTypeOf<LoroSchemaText>();
    chat.insert(0, "!");
    expectTypeOf(chat.toJSON()).toEqualTypeOf<string>();
    expectTypeOf(docStorage.chats.toJSON()).toEqualTypeOf<Record<string, string>>();

    docStorage.meta.set("role", "admin");
    expectTypeOf(docStorage.meta.get("role")).toEqualTypeOf<string>();
    expectTypeOf(docStorage.meta.toJSON()).toEqualTypeOf<Record<string, string>>();
    expectTypeOf(docStorage.meta.keys()).toEqualTypeOf<string[]>();
    expectTypeOf(docStorage.meta.values()).toEqualTypeOf<string[]>();
    // @ts-expect-error schema map toJSON values are strings
    const _metaJson: Record<string, number> = docStorage.meta.toJSON();

    const nativeNestedMap = loro.loroMap([["n", 1]]);
    nativeNestedMap satisfies LoroSchemaMap<Record<string, number>, Record<string, number>>;
    expectTypeOf(nativeNestedMap).toExtend<
        LoroSchemaMap<Record<string, number>, Record<string, number>>
    >();
    docStorage.nestedMaps.setContainer("group", loro.loroMap([["n", 1]]));
    docStorage.nestedMaps.setContainer("native", nativeNestedMap);
    const nestedMap = docStorage.nestedMaps.get("group");
    nestedMap.set("n", 2);
    expectTypeOf(nestedMap.get("n")).toEqualTypeOf<number>();
    expectTypeOf(docStorage.nestedMaps.toJSON()).toEqualTypeOf<
        Record<string, Record<string, number>>
    >();

    docStorage.title.insert(0, "Hello");
    expectTypeOf(docStorage.title.toJSON()).toEqualTypeOf<string>();
    expectTypeOf(docStorage.title.getAttached()).toEqualTypeOf<LoroSchemaText | undefined>();
    // @ts-expect-error schema text toJSON is string, not number
    const _titleJson: number = docStorage.title.toJSON();

    docStorage.todos.push("write");
    docStorage.todos.set(0, "read");
    expectTypeOf(docStorage.todos.get(0)).toEqualTypeOf<string>();
    expectTypeOf(docStorage.todos.toJSON()).toEqualTypeOf<string[]>();

    docStorage.score.increment(1);
    expectTypeOf(docStorage.score.toJSON()).toEqualTypeOf<number>();

    docStorage.tree.createNode();
    expectTypeOf(docStorage.tree.toJSON()).toEqualTypeOf<unknown>();
    expectTypeOf(docStorage.tree.getAttached()).toEqualTypeOf<LoroSchemaTree | undefined>();

    // @ts-expect-error string lists reject numbers
    docStorage.groceries.push(1);
    // @ts-expect-error string lists reject numbers
    docStorage.groceries.insert(0, 1);
    // @ts-expect-error number lists reject strings
    docStorage.counts.push("1");
    // @ts-expect-error object lists reject maps
    docStorage.profiles.push(loro.loroMap([["id", "1"]]));
    // @ts-expect-error object lists reject incomplete objects
    docStorage.profiles.push({ id: "1" });
    // @ts-expect-error nested map lists reject plain objects
    docStorage.messages.pushContainer({ message: "hello" });
    // @ts-expect-error nested map values are strings
    message.set("message", 1);
    // @ts-expect-error nested lists reject numbers
    nestedList.push(1);
    // @ts-expect-error mixed lists reject numbers
    docStorage.mixed.push(1);
    // @ts-expect-error chat values must be LoroText containers
    docStorage.chats.setContainer("chat3", "plain");
    // @ts-expect-error string maps reject numbers
    docStorage.meta.set("role", 1);
    // @ts-expect-error nested maps reject numbers
    docStorage.nestedMaps.setContainer("group", 1);
    // @ts-expect-error nested map values are numbers
    nestedMap.set("n", "2");
    // @ts-expect-error LoroText insert requires a string
    docStorage.title.insert(0, 1);
    // @ts-expect-error movable lists reject numbers
    docStorage.todos.push(1);
});

const io = createIO().platform(platformCloudflare()).config({
    secret: "test-secret",
    treaty,
});

const ioServer = io.server({
    getInitialStorage: () => null,
});

const client = createClient<typeof ioServer>().config({
    authEndpoint: () => "",
    treaty,
    initialStorage: {
        groceries: [],
        counts: [],
        profiles: [],
        messages: [],
        nestedLists: [],
        mixed: [],
        chats: {},
        meta: {},
        nestedMaps: {},
        title: "",
        todos: [],
        score: 0,
    },
});

const room = client.createRoom("schema-room");

expectTypeOf(room.storage.groceries.getRawField()).toEqualTypeOf<LoroSchemaList<
    string,
    string
> | null>();
expectTypeOf(room.storage.messages.getRawField()).toEqualTypeOf<LoroSchemaList<
    MessageMap,
    { message: string; name: string }
> | null>();
expectTypeOf(room.storage.chats.getRawField()).toEqualTypeOf<LoroSchemaMap<
    Record<string, LoroSchemaText>,
    Record<string, string>
> | null>();
expectTypeOf(room.storage.title.getRawField()).toEqualTypeOf<LoroSchemaText | null>();
expectTypeOf(room.storage.todos.getRawField()).toEqualTypeOf<LoroSchemaMovableList<
    string,
    string
> | null>();
expectTypeOf(room.storage.score.getRawField()).toEqualTypeOf<LoroCounter | null>();
expectTypeOf(room.storage.tree.getRawField()).toEqualTypeOf<LoroSchemaTree | null>();
expectTypeOf(room.storage.getData()).toEqualTypeOf<StorageJson | null>();
expectTypeOf(room.storage.messages.getData()).toEqualTypeOf<
    { message: string; name: string }[] | null
>();
expectTypeOf<StorageJson["messages"]>().toEqualTypeOf<{ message: string; name: string }[]>();
expectTypeOf<StorageJson["chats"]>().toEqualTypeOf<Record<string, string>>();

const groceries = room.storage.groceries.getRawField();
if (groceries) {
    groceries satisfies LoroList<string>;
    groceries.push("milk");
    // @ts-expect-error getRawField lists reject numbers
    groceries.push(1);
}

room.transact((docStorage) => {
    expectTypeOf(docStorage).toEqualTypeOf<Storage>();
    docStorage.groceries.push("eggs");
    docStorage.chats.setContainer("chat1", loro.loroText("hello"));
    docStorage.title.insert(0, "Hi");
    // @ts-expect-error transact lists reject numbers
    docStorage.groceries.push(1);
    // @ts-expect-error transact maps reject numbers
    docStorage.meta.set("role", 1);
});

expectTypeOf(room.getDoc().get()).toEqualTypeOf<Storage>();

const { storage: storageHooks } = createBundle(client);

expectTypeOf(storageHooks.useData()).toEqualTypeOf<StorageJson | null>();
expectTypeOf(storageHooks.groceries.useData()).toEqualTypeOf<string[] | null>();
expectTypeOf(storageHooks.messages.useData()).toEqualTypeOf<
    { message: string; name: string }[] | null
>();

const groceriesField = storageHooks.groceries.useRawField();
const messagesField = storageHooks.messages.useRawField();
const chatsField = storageHooks.chats.useRawField();
const titleField = storageHooks.title.useRawField();
const todosField = storageHooks.todos.useRawField();

expectTypeOf(groceriesField).toEqualTypeOf<LoroSchemaList<string, string> | null>();
expectTypeOf(messagesField).toEqualTypeOf<LoroSchemaList<
    MessageMap,
    { message: string; name: string }
> | null>();
expectTypeOf(chatsField).toEqualTypeOf<LoroSchemaMap<
    Record<string, LoroSchemaText>,
    Record<string, string>
> | null>();
expectTypeOf(titleField).toEqualTypeOf<LoroSchemaText | null>();
expectTypeOf(todosField).toEqualTypeOf<LoroSchemaMovableList<string, string> | null>();

if (groceriesField) {
    groceriesField satisfies LoroList<string>;
    groceriesField.push("bread");
    // @ts-expect-error useRawField lists reject numbers
    groceriesField.push(1);
}

if (messagesField) {
    messagesField.get(0) satisfies LoroMap<{ message: string; name: string }>;
    messagesField.get(0).set("message", "updated");
    // @ts-expect-error nested field maps reject numbers
    messagesField[1].get(0).set("message", 1);
    // @ts-expect-error nested field maps reject unknown keys
    messagesField[1].get(0).set("role", "admin");
}
