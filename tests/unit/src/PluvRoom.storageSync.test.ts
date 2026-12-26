import { PluvRoom } from "@pluv/client";
import type { AbstractCrdtDocFactory } from "@pluv/crdt";
import { l } from "@pluv/crdt-loro/schema";
import { y } from "@pluv/crdt-yjs/schema";
import { createTreaty } from "@pluv/treaty";
import { describe, expect, it } from "vitest";
import { z } from "zod";

type SyncDoc = {
    applyEncodedState(params: { update: string }): SyncDoc;
    captureUpdate(fn: () => void): string | null;
    destroy(): void;
    encodeDiff(stateVector: string): string;
    get(key: "content"): { insert(index: number, text: string): void; toString(): string };
    getEncodedState(): string;
    getStateVector(): string;
    hasPending(): boolean;
    isEmpty(): boolean;
    transact(fn: () => void): unknown;
};

type SyncStorage = AbstractCrdtDocFactory<any, any, any, any>;

type Sent = { type: string; data: unknown };

const flush = async (): Promise<void> => {
    await Promise.resolve();
    await Promise.resolve();
};

const syncCount = (sent: Sent[]): number => {
    return sent.filter((message) => message.type === "$syncStorage").length;
};

const createRoom = (storage: SyncStorage) => {
    const sent: Sent[] = [];
    const treaty = createTreaty({
        user: z.object({ id: z.string() }),
        presence: z.object({}),
        storage,
    }).router({});
    const room = new PluvRoom("storage-sync", {
        authEndpoint: () => "",
        limits: {},
        presence: treaty.presence,
        storage: treaty.storage,
        treaty,
        initialPresence: {},
        initialStorage: { content: "" },
    });
    const internal = room as unknown as {
        _crdtManager: { doc: SyncDoc };
        _onMessage: (event: { data: string }) => void;
        _state: {
            connection: { id: string | null };
            webSocket: { readyState: number; send: (data: string) => void } | null;
        };
    };

    internal._state.webSocket = {
        readyState: WebSocket.OPEN,
        send(data: string) {
            sent.push(JSON.parse(data) as Sent);
        },
    };

    const deliver = (type: string, data: unknown, connectionId: string | null = "session-1") => {
        internal._onMessage({
            data: JSON.stringify({
                type,
                data,
                ...(connectionId === null ? {} : { connectionId }),
            }),
        });
    };

    return { deliver, internal, room, sent };
};

const history = (storage: SyncStorage) => {
    const source = storage.getInitialized() as SyncDoc;

    source.transact(() => {
        source.get("content").insert(0, "hello");
    });

    const earlier = source.getEncodedState();
    const later = source.captureUpdate(() => {
        source.get("content").insert(5, " world");
    });

    source.destroy();

    if (!later) throw new Error("Expected a later update");

    return { earlier, later };
};

/**
 * @description What `encodeDiff` returns once the server already has the caller's integrated
 * state. Yjs and Loro both send a small header here, not an empty string.
 */
const nothingNew = (storage: SyncStorage, doc: SyncDoc): string => {
    const integrated = doc.getEncodedState();
    const server = storage.getEmpty() as SyncDoc;

    if (integrated) server.applyEncodedState({ update: integrated });

    try {
        return server.encodeDiff(doc.getStateVector());
    } finally {
        server.destroy();
    }
};

const scenarios = [
    { name: "yjs", storage: y.schema({ content: y.yText() }) },
    { name: "loro", storage: l.schema({ content: l.loroText() }) },
];

describe.each(scenarios)("PluvRoom storage sync ($name)", ({ storage }) => {
    it("holds a live diff until the initial storage arrives", async () => {
        const { deliver, internal, room } = createRoom(storage);
        const { earlier, later } = history(storage);

        deliver("$storageUpdated", { state: later });

        expect(internal._crdtManager.doc.isEmpty()).toBe(true);
        expect(room.storage.content.getRawField()).toBeNull();

        deliver("$storageReceived", { changeKind: "unchanged", state: earlier });
        await flush();

        expect(room.storage.content.getRawField()?.toString()).toBe("hello world");
        expect(internal._crdtManager.doc.hasPending()).toBe(false);
    });

    it("requests the missing changes and applies them", async () => {
        const { deliver, internal, room, sent } = createRoom(storage);
        const { earlier, later } = history(storage);

        deliver("$storageReceived", { changeKind: "unchanged", state: later });
        await flush();

        expect(internal._crdtManager.doc.hasPending()).toBe(true);
        expect(syncCount(sent)).toBe(1);

        deliver("$storageDiff", { update: earlier });

        expect(room.storage.content.getRawField()?.toString()).toBe("hello world");
        expect(internal._crdtManager.doc.hasPending()).toBe(false);
        expect(syncCount(sent)).toBe(1);
    });

    it("stops asking when a diff does not change the document", async () => {
        const { deliver, internal, sent } = createRoom(storage);
        const { later } = history(storage);

        deliver("$storageReceived", { changeKind: "unchanged", state: later });
        await flush();

        for (let attempt = 0; attempt < 20; attempt += 1) {
            deliver("$storageDiff", { update: "" });
        }

        const update = nothingNew(storage, internal._crdtManager.doc);

        expect(update).not.toBe("");

        for (let attempt = 0; attempt < 20; attempt += 1) {
            deliver("$storageDiff", { update });
        }

        deliver("$storageUpdated", { state: later });

        expect(internal._crdtManager.doc.hasPending()).toBe(true);
        expect(syncCount(sent)).toBe(2);
    });

    it("replies each time the server asks for the missing history", async () => {
        const { deliver, internal, sent } = createRoom(storage);
        const { earlier } = history(storage);

        internal._state.connection = {
            ...internal._state.connection,
            id: "session-1",
        };
        deliver("$storageReceived", { changeKind: "unchanged", state: earlier });
        await flush();

        const stateVector = internal._crdtManager.doc.getStateVector();
        const sentBefore = sent.length;

        deliver("$storageResync", { stateVector });
        deliver("$storageResync", { stateVector });
        deliver("$storageResync", { stateVector: `${stateVector}x` }, "someone-else");

        const replies = sent
            .slice(sentBefore)
            .filter((message) => message.type === "$updateStorage");

        expect(replies).toHaveLength(2);
        expect(replies.map((message) => message.data)).toEqual([
            {
                origin: "session-1",
                resync: true,
                update: internal._crdtManager.doc.encodeDiff(stateVector),
            },
            {
                origin: "session-1",
                resync: true,
                update: internal._crdtManager.doc.encodeDiff(stateVector),
            },
        ]);
    });

    it("ignores a storage diff that has no connection id", async () => {
        const { deliver, internal, sent } = createRoom(storage);
        const { earlier, later } = history(storage);

        deliver("$storageReceived", { changeKind: "unchanged", state: later });
        await flush();

        deliver("$storageDiff", { update: earlier }, null);

        expect(internal._crdtManager.doc.hasPending()).toBe(true);
        expect(syncCount(sent)).toBe(1);
    });
});
