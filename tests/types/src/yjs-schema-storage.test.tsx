import { createClient } from "@pluv/client";
import { json } from "@pluv/crdt/schema";
import { yjs } from "@pluv/crdt-yjs";
import {
    y,
    type InferYjsJson,
    type InferYjsStorage,
    type YjsSchemaArray,
    type YjsSchemaMap,
    type YjsSchemaText,
} from "@pluv/crdt-yjs/schema";
import { createIO } from "@pluv/io";
import { platformCloudflare } from "@pluv/platform-cloudflare";
import { createBundle } from "@pluv/react";
import { createTreaty } from "@pluv/treaty";
import { expectTypeOf } from "expect-type";
import {
    Array as YArray,
    Map as YMap,
    Text as YText,
    XmlElement as YXmlElement,
    XmlFragment as YXmlFragment,
    XmlText as YXmlText,
} from "yjs";
import { z } from "zod";

const storage = y.schema({
    groceries: y.yArray(json.string()),
    counts: y.yArray(json.number()),
    profiles: y.yArray(
        json.object({
            id: json.string(),
            name: json.string(),
        }),
    ),
    messages: y.yArray(y.yMap(json.string())),
    nestedLists: y.yArray(y.yArray(json.string())),
    mixed: y.yArray(json.$union([json.string(), y.yMap(json.number())])),
    chats: y.yMap(y.yText()),
    meta: y.yMap(json.string()),
    nestedMaps: y.yMap(y.yMap(json.number())),
    title: y.yText(),
    body: y.yXmlText(),
    block: y.yXmlElement(),
    fragment: y.yXmlFragment(),
});

type Storage = InferYjsStorage<typeof storage>;
type StorageJson = InferYjsJson<typeof storage>;
type Profile = Storage["profiles"] extends YjsSchemaArray<infer TItem, unknown> ? TItem : never;

expectTypeOf<Storage["groceries"]>().toEqualTypeOf<YjsSchemaArray<string, string>>();
expectTypeOf<Storage["counts"]>().toEqualTypeOf<YjsSchemaArray<number, number>>();
expectTypeOf<Storage["messages"]>().toEqualTypeOf<
    YjsSchemaArray<YjsSchemaMap<string, string>, Record<string, string>>
>();
expectTypeOf<Storage["nestedLists"]>().toEqualTypeOf<
    YjsSchemaArray<YjsSchemaArray<string, string>, string[]>
>();
expectTypeOf<Storage["mixed"]>().toEqualTypeOf<
    YjsSchemaArray<string | YjsSchemaMap<number, number>, string | Record<string, number>>
>();
expectTypeOf<Storage["chats"]>().toEqualTypeOf<YjsSchemaMap<YjsSchemaText, string>>();
expectTypeOf<Storage["meta"]>().toEqualTypeOf<YjsSchemaMap<string, string>>();
expectTypeOf<Storage["nestedMaps"]>().toEqualTypeOf<
    YjsSchemaMap<YjsSchemaMap<number, number>, Record<string, number>>
>();
expectTypeOf<Storage["title"]>().toEqualTypeOf<YjsSchemaText>();
expectTypeOf<Storage["body"]>().toEqualTypeOf<YXmlText>();
expectTypeOf<Storage["block"]>().toEqualTypeOf<YXmlElement>();
expectTypeOf<Storage["fragment"]>().toEqualTypeOf<YXmlFragment>();
expectTypeOf<Profile>().toExtend<{ id: string; name: string }>();

const treaty = createTreaty({
    user: z.object({ id: z.string() }),
    storage,
});

treaty.procedure.storage.resolve((_input, { storage: docStorage }) => {
    expectTypeOf(docStorage).toEqualTypeOf<Storage>();

    expectTypeOf(docStorage.groceries).toExtend<YArray<string>>();
    expectTypeOf(docStorage.meta).toExtend<YMap<string>>();
    expectTypeOf(docStorage.title).toExtend<YText>();
    docStorage.groceries satisfies YArray<string>;
    docStorage.meta satisfies YMap<string>;
    docStorage.title satisfies YText;
    docStorage.messages satisfies YArray<YMap<string>>;
    docStorage.chats satisfies YMap<YText>;
    docStorage.body satisfies YXmlText;
    docStorage.block satisfies YXmlElement;
    docStorage.fragment satisfies YXmlFragment;

    docStorage.groceries.push(["milk"]);
    docStorage.groceries.insert(0, ["eggs"]);
    docStorage.groceries.unshift(["bread"]);
    expectTypeOf<Parameters<Storage["groceries"]["push"]>>().toEqualTypeOf<[content: string[]]>();
    expectTypeOf<Parameters<Storage["groceries"]["insert"]>>().toEqualTypeOf<
        [index: number, content: string[]]
    >();
    expectTypeOf<Parameters<Storage["groceries"]["unshift"]>>().toEqualTypeOf<
        [content: string[]]
    >();
    expectTypeOf<Parameters<Storage["groceries"]["delete"]>>().toEqualTypeOf<
        [index: number, length?: number]
    >();
    expectTypeOf(docStorage.groceries.get(0)).toEqualTypeOf<string>();
    expectTypeOf(docStorage.groceries.toArray()).toEqualTypeOf<string[]>();
    expectTypeOf(docStorage.groceries.slice()).toEqualTypeOf<string[]>();
    expectTypeOf(docStorage.groceries.toJSON()).toEqualTypeOf<string[]>();
    expectTypeOf(docStorage.groceries.clone()).toEqualTypeOf<YjsSchemaArray<string, string>>();
    expectTypeOf(docStorage.groceries.clone().toJSON()).toEqualTypeOf<string[]>();
    docStorage.groceries.map((item, _index, array) => {
        expectTypeOf(item).toEqualTypeOf<string>();
        expectTypeOf(array).toEqualTypeOf<YjsSchemaArray<string, string>>();
        expectTypeOf(array.toJSON()).toEqualTypeOf<string[]>();
        return item;
    });
    docStorage.groceries.forEach((item, _index, array) => {
        expectTypeOf(item).toEqualTypeOf<string>();
        expectTypeOf(array).toEqualTypeOf<YjsSchemaArray<string, string>>();
        expectTypeOf(array.toJSON()).toEqualTypeOf<string[]>();
    });
    docStorage.groceries.observe((event) => {
        expectTypeOf(event.target).toEqualTypeOf<YjsSchemaArray<string, string>>();
        expectTypeOf(event.target.toJSON()).toEqualTypeOf<string[]>();
    });
    // @ts-expect-error schema array toJSON is string[], not number[]
    const _groceryJson: number[] = docStorage.groceries.toJSON();
    // @ts-expect-error schema array toJSON items are strings
    docStorage.groceries.toJSON()[0]?.toFixed();
    // @ts-expect-error cloned schema array toJSON is string[], not number[]
    const _clonedGroceryJson: number[] = docStorage.groceries.clone().toJSON();
    docStorage.groceries.observe((event) => {
        // @ts-expect-error observed schema array toJSON is string[], not number[]
        const _observedGroceryJson: number[] = event.target.toJSON();
    });

    docStorage.counts.push([1]);
    expectTypeOf(docStorage.counts.get(0)).toEqualTypeOf<number>();
    expectTypeOf(docStorage.counts.toJSON()).toEqualTypeOf<number[]>();

    docStorage.profiles.push([{ id: "1", name: "ada" }]);
    expectTypeOf(docStorage.profiles.get(0).id).toEqualTypeOf<string>();
    expectTypeOf(docStorage.profiles.get(0).name).toEqualTypeOf<string>();
    expectTypeOf(docStorage.profiles.toJSON()[0]).toExtend<Profile | undefined>();

    const nativeMessage = new YMap<string>([["message", "hello"]]);
    const helperMessage = yjs.yMap([
        ["message", "hello"],
        ["name", "ada"],
    ]);
    nativeMessage satisfies YjsSchemaMap<string, string>;
    helperMessage satisfies YjsSchemaMap<string, string>;
    expectTypeOf(nativeMessage).toExtend<YjsSchemaMap<string, string>>();
    expectTypeOf(helperMessage).toExtend<YjsSchemaMap<string, string>>();
    docStorage.messages.push([helperMessage]);
    docStorage.messages.push([nativeMessage]);
    docStorage.messages.insert(0, [nativeMessage]);
    docStorage.messages.unshift([helperMessage]);
    const message = docStorage.messages.get(0);
    message satisfies YMap<string>;
    message.set("message", "updated");
    expectTypeOf(message.get("message")).toEqualTypeOf<string | undefined>();
    expectTypeOf(message.toJSON()).toEqualTypeOf<Record<string, string>>();
    expectTypeOf(docStorage.messages.toJSON()).toEqualTypeOf<Record<string, string>[]>();

    const helperList = yjs.yArray(["a"]);
    const nativeList = new YArray<string>();
    helperList satisfies YjsSchemaArray<string, string>;
    nativeList satisfies YjsSchemaArray<string, string>;
    expectTypeOf(helperList).toExtend<YjsSchemaArray<string, string>>();
    expectTypeOf(nativeList).toExtend<YjsSchemaArray<string, string>>();
    nativeList.push(["b"]);
    docStorage.nestedLists.push([helperList]);
    docStorage.nestedLists.push([nativeList]);
    const nestedList = docStorage.nestedLists.get(0);
    nestedList.push(["c"]);
    expectTypeOf(nestedList.get(0)).toEqualTypeOf<string>();
    expectTypeOf(docStorage.nestedLists.toJSON()).toEqualTypeOf<string[][]>();

    docStorage.mixed.push(["plain"]);
    docStorage.mixed.push([yjs.yMap([["n", 1]])]);
    const mixedItem = docStorage.mixed.get(0);
    expectTypeOf(mixedItem).toEqualTypeOf<string | YjsSchemaMap<number, number>>();
    if (typeof mixedItem !== "string") {
        mixedItem.set("n", 2);
        expectTypeOf(mixedItem.get("n")).toEqualTypeOf<number | undefined>();
        // @ts-expect-error mixed map values are numbers
        mixedItem.set("n", "no");
    }

    const helperChat = yjs.yText("hello");
    const nativeChat = new YText("world");
    helperChat satisfies YjsSchemaText;
    nativeChat satisfies YjsSchemaText;
    expectTypeOf(helperChat).toExtend<YjsSchemaText>();
    expectTypeOf(nativeChat).toExtend<YjsSchemaText>();
    docStorage.chats.set("chat1", helperChat);
    docStorage.chats.set("chat2", nativeChat);
    const chat = docStorage.chats.get("chat1");
    expectTypeOf(chat).toEqualTypeOf<YjsSchemaText | undefined>();
    chat?.insert(0, "!");
    expectTypeOf(chat?.toJSON()).toEqualTypeOf<string | undefined>();
    expectTypeOf(docStorage.chats.toJSON()).toEqualTypeOf<Record<string, string>>();

    docStorage.meta.set("role", "admin");
    expectTypeOf(docStorage.meta.get("role")).toEqualTypeOf<string | undefined>();
    expectTypeOf(docStorage.meta.toJSON()).toEqualTypeOf<Record<string, string>>();
    expectTypeOf(docStorage.meta.clone()).toEqualTypeOf<YjsSchemaMap<string, string>>();
    expectTypeOf(docStorage.meta.clone().toJSON()).toEqualTypeOf<Record<string, string>>();
    docStorage.meta.forEach((value, _key, map) => {
        expectTypeOf(value).toEqualTypeOf<string>();
        expectTypeOf(map).toEqualTypeOf<YjsSchemaMap<string, string>>();
        expectTypeOf(map.toJSON()).toEqualTypeOf<Record<string, string>>();
    });
    docStorage.meta.observe((event) => {
        expectTypeOf(event.target).toEqualTypeOf<YjsSchemaMap<string, string>>();
        expectTypeOf(event.target.toJSON()).toEqualTypeOf<Record<string, string>>();
    });
    // @ts-expect-error schema map toJSON values are strings
    const _metaJson: Record<string, number> = docStorage.meta.toJSON();
    // @ts-expect-error cloned schema map toJSON values are strings
    const _clonedMetaJson: Record<string, number> = docStorage.meta.clone().toJSON();
    docStorage.meta.observe((event) => {
        // @ts-expect-error observed schema map toJSON values are strings
        const _observedMetaJson: Record<string, number> = event.target.toJSON();
    });

    const nativeNestedMap = new YMap<number>([["n", 1]]);
    nativeNestedMap satisfies YjsSchemaMap<number, number>;
    expectTypeOf(nativeNestedMap).toExtend<YjsSchemaMap<number, number>>();
    docStorage.nestedMaps.set("group", yjs.yMap([["n", 1]]));
    docStorage.nestedMaps.set("native", nativeNestedMap);
    const nestedMap = docStorage.nestedMaps.get("group");
    nestedMap?.set("n", 2);
    expectTypeOf(nestedMap?.get("n")).toEqualTypeOf<number | undefined>();
    expectTypeOf(docStorage.nestedMaps.toJSON()).toEqualTypeOf<
        Record<string, Record<string, number>>
    >();

    docStorage.title.insert(0, "Hello");
    expectTypeOf(docStorage.title.toJSON()).toEqualTypeOf<string>();

    docStorage.body.insert(0, "xml");
    expectTypeOf(docStorage.body).toEqualTypeOf<YXmlText>();
    expectTypeOf(docStorage.block).toEqualTypeOf<YXmlElement>();
    expectTypeOf(docStorage.fragment).toEqualTypeOf<YXmlFragment>();

    // @ts-expect-error string arrays reject numbers
    docStorage.groceries.push([1]);
    // @ts-expect-error string arrays reject numbers
    docStorage.groceries.insert(0, [1]);
    // @ts-expect-error string arrays reject numbers
    docStorage.groceries.unshift([1]);
    // @ts-expect-error number arrays reject strings
    docStorage.counts.push(["1"]);
    // @ts-expect-error object arrays reject maps
    docStorage.profiles.push([yjs.yMap([["id", "1"]])]);
    // @ts-expect-error object arrays reject incomplete objects
    docStorage.profiles.push([{ id: "1" }]);
    // @ts-expect-error nested map arrays reject plain objects
    // oxlint-disable-next-line typescript/no-unsafe-class-instance-assignment -- intentional invalid object for the type assertion
    docStorage.messages.push([{ message: "hello" }]);
    // @ts-expect-error nested map values are strings
    message.set("message", 1);
    // @ts-expect-error nested arrays reject strings
    nestedList.push([1]);
    // @ts-expect-error mixed arrays reject numbers
    docStorage.mixed.push([1]);
    // @ts-expect-error chat values must be YText shares
    docStorage.chats.set("chat3", "plain");
    // @ts-expect-error string maps reject numbers
    docStorage.meta.set("role", 1);
    // @ts-expect-error nested maps reject numbers
    docStorage.nestedMaps.set("group", 1);
    // @ts-expect-error nested map values are numbers
    nestedMap?.set("n", "2");
    // @ts-expect-error YText insert requires a string
    docStorage.title.insert(0, 1);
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
    },
});

const room = client.createRoom("schema-room");

expectTypeOf(room.storage.groceries.getRawField()).toEqualTypeOf<YjsSchemaArray<
    string,
    string
> | null>();
expectTypeOf(room.storage.messages.getRawField()).toEqualTypeOf<YjsSchemaArray<
    YjsSchemaMap<string, string>,
    Record<string, string>
> | null>();
expectTypeOf(room.storage.chats.getRawField()).toEqualTypeOf<YjsSchemaMap<
    YjsSchemaText,
    string
> | null>();
expectTypeOf(room.storage.title.getRawField()).toEqualTypeOf<YjsSchemaText | null>();
expectTypeOf(room.storage.body.getRawField()).toEqualTypeOf<YXmlText | null>();
expectTypeOf(room.storage.block.getRawField()).toEqualTypeOf<YXmlElement | null>();
expectTypeOf(room.storage.fragment.getRawField()).toEqualTypeOf<YXmlFragment | null>();
expectTypeOf(room.storage.getData()).toEqualTypeOf<StorageJson | null>();
expectTypeOf(room.storage.groceries.getData()).toEqualTypeOf<string[] | null>();
expectTypeOf(room.storage.messages.getData()).toEqualTypeOf<Record<string, string>[] | null>();
expectTypeOf<StorageJson["messages"]>().toEqualTypeOf<Record<string, string>[]>();
expectTypeOf<StorageJson["chats"]>().toEqualTypeOf<Record<string, string>>();

const groceries = room.storage.groceries.getRawField();
if (groceries) {
    groceries satisfies YArray<string>;
    groceries.push(["milk"]);
    expectTypeOf(groceries.toJSON()).toEqualTypeOf<string[]>();
    // @ts-expect-error getRawField arrays reject numbers
    groceries.push([1]);
}

room.transact((docStorage) => {
    expectTypeOf(docStorage).toEqualTypeOf<Storage>();
    docStorage.groceries.push(["eggs"]);
    docStorage.chats.set("chat1", yjs.yText("hello"));
    docStorage.title.insert(0, "Hi");
    // @ts-expect-error transact arrays reject numbers
    docStorage.groceries.push([1]);
    // @ts-expect-error transact maps reject numbers
    docStorage.meta.set("role", 1);
});

expectTypeOf(room.getDoc().get()).toEqualTypeOf<Storage>();

const { storage: storageHooks } = createBundle(client);

expectTypeOf(storageHooks.useData()).toEqualTypeOf<StorageJson | null>();
expectTypeOf(storageHooks.groceries.useData()).toEqualTypeOf<string[] | null>();
expectTypeOf(storageHooks.messages.useData()).toEqualTypeOf<Record<string, string>[] | null>();

const groceriesField = storageHooks.groceries.useRawField();
const messagesField = storageHooks.messages.useRawField();
const chatsField = storageHooks.chats.useRawField();
const titleField = storageHooks.title.useRawField();
const bodyField = storageHooks.body.useRawField();

expectTypeOf(groceriesField).toEqualTypeOf<YjsSchemaArray<string, string> | null>();
expectTypeOf(messagesField).toEqualTypeOf<YjsSchemaArray<
    YjsSchemaMap<string, string>,
    Record<string, string>
> | null>();
expectTypeOf(chatsField).toEqualTypeOf<YjsSchemaMap<YjsSchemaText, string> | null>();
expectTypeOf(titleField).toEqualTypeOf<YjsSchemaText | null>();
expectTypeOf(bodyField).toEqualTypeOf<YXmlText | null>();

if (groceriesField) {
    groceriesField satisfies YArray<string>;
    groceriesField.push(["bread"]);
    // @ts-expect-error useRawField arrays reject numbers
    groceriesField.push([1]);
}

if (messagesField) {
    messagesField.get(0) satisfies YMap<string>;
    messagesField.get(0).set("message", "updated");
    // @ts-expect-error nested field maps reject numbers
    messagesField.get(0).set("message", 1);
}
