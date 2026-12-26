import { MockedRoom, PluvRoom } from "@pluv/client";
import { json } from "@pluv/crdt/schema";
import { y } from "@pluv/crdt-yjs/schema";
import { createTreaty } from "@pluv/treaty";
import { ConnectionState, StorageState } from "@pluv/types";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { deferred, tick } from "./__utils__";

const user = z.object({ id: z.string() });
const presence = z.object({ selectionId: z.string().nullable() });
const storage = y.schema({
    messages: y.yArray(json.string()),
});

const t = createTreaty({ user, presence, storage });
const select = t.procedure.presence
    .input(z.object({ id: z.string().nullable() }))
    .resolve(({ id }) => ({ selectionId: id }));
const addMessage = t.procedure.storage
    .input(z.object({ text: z.string() }))
    .resolve(({ text }, { storage: docStorage }) => {
        docStorage.messages.push([text]);
    });
const rawPush = t.procedure.storage.input(z.object({ text: z.string() })).resolve(
    ({ text }, { storage: docStorage }) => {
        docStorage.messages.push([text]);
    },
    { transact: false },
);
const treaty = t.router({ select, addMessage, rawPush });

type TestDefs = {
    io: any;
    treaty: typeof treaty;
    presence: typeof treaty.presence;
    metadata: undefined;
    storage: typeof treaty.storage;
};

const seedMyself = (room: MockedRoom<TestDefs>): void => {
    (
        room as unknown as { _usersManager: { setMyself: (params: any) => void } }
    )._usersManager.setMyself({
        connectionId: "mocked",
        data: { id: "ada" },
        kind: "user",
        presence: { selectionId: null },
    });
};

describe("PluvRoom treaty invoke", () => {
    it("throws when presence is invoked before the local user exists", async () => {
        const room = new PluvRoom<TestDefs>("client-presence", {
            authEndpoint: () => "",
            limits: {},
            presence: treaty.presence,
            storage: treaty.storage,
            treaty,
            initialPresence: { selectionId: null },
            initialStorage: { messages: [] },
        });

        await expect(room.treaty.presence.select({ id: "item" })).rejects.toThrow(
            /local user is available/,
        );
        await expect(
            (room.treaty.presence as (name: string, data: unknown) => Promise<void>)("missing", {
                id: null,
            }),
        ).rejects.toThrow('Unknown presence procedure "missing"');
    });

    it("throws when storage is invoked before storage is loaded", () => {
        const room = new PluvRoom<TestDefs>("client-storage", {
            authEndpoint: () => "",
            limits: {},
            presence: treaty.presence,
            storage: treaty.storage,
            treaty,
            initialPresence: { selectionId: null },
            initialStorage: { messages: [] },
        });

        expect(() => room.treaty.storage.addMessage({ text: "hello" })).toThrow(
            /storage is loaded/,
        );
        expect(room.storage.messages.getRawField()).toBeNull();
    });

    it("throws when storage is invoked after register and before storage sync", () => {
        const room = new PluvRoom<TestDefs>("client-storage-loading", {
            authEndpoint: () => "",
            limits: {},
            presence: treaty.presence,
            storage: treaty.storage,
            treaty,
            initialPresence: { selectionId: null },
            initialStorage: { messages: [] },
        });
        const internals = room as unknown as {
            _state: {
                connection: { id: string | null };
                storage: { state: string };
            };
            _usersManager: { setMyself: (params: any) => void };
        };

        internals._state.connection.id = "conn-1";
        internals._state.storage.state = StorageState.Loading;
        internals._usersManager.setMyself({
            connectionId: "conn-1",
            data: { id: "ada" },
            kind: "user",
            presence: { selectionId: null },
        });

        expect(room.storage.messages.getRawField()).toBeNull();
        expect(() => room.treaty.storage.addMessage({ text: "hello" })).toThrow(
            /storage is loaded/,
        );
        expect(room.getDoc().toJson().messages).not.toEqual(["hello"]);
    });

    it("throws when storage is loaded but there is no connection id", () => {
        const room = new PluvRoom<TestDefs>("client-storage-offline", {
            authEndpoint: () => "",
            limits: {},
            presence: treaty.presence,
            storage: treaty.storage,
            treaty,
            initialPresence: { selectionId: null },
            initialStorage: { messages: [] },
        });
        const internals = room as unknown as {
            _state: {
                connection: { id: string | null };
                storage: { state: string };
            };
            _usersManager: { setMyself: (params: any) => void };
        };

        internals._state.storage.state = StorageState.Offline;
        internals._usersManager.setMyself({
            connectionId: "conn-1",
            data: { id: "ada" },
            kind: "user",
            presence: { selectionId: null },
        });

        expect(() => room.treaty.storage.addMessage({ text: "hello" })).toThrow(/connection id/);
    });

    it("waits for an async presence resolver before applying the patch", async () => {
        const gate = deferred<void>();
        const local = createTreaty({ user, presence, storage });
        const selectPresence = local.procedure.presence
            .input(z.object({ id: z.string().nullable() }))
            .resolve(async ({ id }) => {
                await gate.promise;

                return { selectionId: id };
            });
        const asyncTreaty = local.router({ select: selectPresence });
        const room = new PluvRoom("client-async-presence", {
            authEndpoint: () => "",
            limits: {},
            presence: asyncTreaty.presence,
            storage: asyncTreaty.storage,
            treaty: asyncTreaty,
            initialPresence: { selectionId: null },
            initialStorage: { messages: [] },
        });

        (
            room as unknown as { _usersManager: { setMyself: (params: any) => void } }
        )._usersManager.setMyself({
            connectionId: "conn-1",
            data: { id: "ada" },
            kind: "user",
            presence: { selectionId: null },
        });

        const pending = room.treaty.presence.select({ id: "item-1" });

        await tick();

        expect(room.getMyPresence()).toEqual({ selectionId: null });

        gate.resolve();
        await pending;

        expect(room.getMyPresence()).toEqual({ selectionId: "item-1" });
    });

    it("drops an older async presence patch when a newer call finishes first", async () => {
        const firstGate = deferred<void>();
        const secondGate = deferred<void>();
        let calls = 0;
        const local = createTreaty({ user, presence, storage });
        const selectPresence = local.procedure.presence
            .input(z.object({ id: z.string().nullable() }))
            .resolve(async ({ id }) => {
                calls += 1;
                await (calls === 1 ? firstGate.promise : secondGate.promise);

                return { selectionId: id };
            });
        const asyncTreaty = local.router({ select: selectPresence });
        const room = new PluvRoom("client-async-presence-order", {
            authEndpoint: () => "",
            limits: {},
            presence: asyncTreaty.presence,
            storage: asyncTreaty.storage,
            treaty: asyncTreaty,
            initialPresence: { selectionId: null },
            initialStorage: { messages: [] },
        });

        (
            room as unknown as { _usersManager: { setMyself: (params: any) => void } }
        )._usersManager.setMyself({
            connectionId: "conn-1",
            data: { id: "ada" },
            kind: "user",
            presence: { selectionId: null },
        });

        const first = room.treaty.presence.select({ id: "old" });
        const second = room.treaty.presence.select({ id: "new" });

        await tick();
        secondGate.resolve();
        await second;

        expect(room.getMyPresence()).toEqual({ selectionId: "new" });

        firstGate.resolve();
        await first;

        expect(room.getMyPresence()).toEqual({ selectionId: "new" });
    });

    it("sends the named storage update after prepare", async () => {
        const gate = deferred<void>();
        const local = createTreaty({ user, presence, storage });
        const addPrepared = local.procedure.storage
            .input(z.object({ text: z.string() }))
            .prepare(async ({ text }) => {
                await gate.promise;

                return text.toUpperCase();
            })
            .resolve((_input, { storage: docStorage }, loaded) => {
                docStorage.messages.push([loaded]);
            });
        const preparedTreaty = local.router({ addPrepared });
        const sent: { type: string; data: { procedure?: string } }[] = [];
        const room = new PluvRoom<{
            io: any;
            treaty: typeof preparedTreaty;
            presence: typeof preparedTreaty.presence;
            metadata: undefined;
            storage: typeof preparedTreaty.storage;
        }>("client-prepare", {
            authEndpoint: () => "",
            limits: {},
            presence: preparedTreaty.presence,
            storage: preparedTreaty.storage,
            treaty: preparedTreaty,
            initialPresence: { selectionId: null },
            initialStorage: { messages: [] },
        });
        const internal = room as unknown as {
            _observeCrdt: () => void;
            _state: {
                connection: { id: string | null };
                storage: { state: string };
                webSocket: { readyState: number; send: (data: string) => void } | null;
            };
            _usersManager: { setMyself: (params: any) => void };
        };

        internal._state.connection.id = "conn-1";
        internal._state.storage.state = StorageState.Synced;
        internal._state.webSocket = {
            readyState: WebSocket.OPEN,
            send(data: string) {
                sent.push(JSON.parse(data) as { type: string; data: { procedure?: string } });
            },
        };
        internal._usersManager.setMyself({
            connectionId: "conn-1",
            data: { id: "ada" },
            kind: "user",
            presence: { selectionId: null },
        });
        room.getDoc().rebuildStorage();
        internal._observeCrdt();

        room.treaty.storage.addPrepared({ text: "hello" });

        await tick();

        expect(sent.filter((message) => message.type === "$updateStorage")).toEqual([]);
        expect(room.getDoc().toJson().messages).toEqual([]);

        gate.resolve();
        await tick();

        expect(room.getDoc().toJson().messages).toEqual(["HELLO"]);
        expect(sent.filter((message) => message.type === "$updateStorage")).toEqual([
            expect.objectContaining({
                type: "$updateStorage",
                data: expect.objectContaining({ procedure: "addPrepared" }),
            }),
        ]);
    });

    it("commits prepared writes in call order", async () => {
        const firstGate = deferred<void>();
        const secondGate = deferred<void>();
        const seen: { value?: unknown } = {};
        const local = createTreaty({ user, presence, storage });
        const addPrepared = local.procedure.storage
            .input(z.object({ text: z.string() }))
            .prepare(async ({ text }, { getStorageJson }) => {
                if (text === "second") seen.value = await getStorageJson();

                await (text === "first" ? firstGate.promise : secondGate.promise);

                return text;
            })
            .resolve((_input, { storage: docStorage }, loaded) => {
                docStorage.messages.push([loaded]);
            });
        const preparedTreaty = local.router({ addPrepared });
        const room = new PluvRoom<{
            io: any;
            treaty: typeof preparedTreaty;
            presence: typeof preparedTreaty.presence;
            metadata: undefined;
            storage: typeof preparedTreaty.storage;
        }>("client-prepare-order", {
            authEndpoint: () => "",
            limits: {},
            presence: preparedTreaty.presence,
            storage: preparedTreaty.storage,
            treaty: preparedTreaty,
            initialPresence: { selectionId: null },
            initialStorage: { messages: [] },
        });
        const internal = room as unknown as {
            _observeCrdt: () => void;
            _state: {
                connection: { id: string | null };
                storage: { state: string };
                webSocket: { readyState: number; send: (data: string) => void } | null;
            };
            _usersManager: { setMyself: (params: any) => void };
        };

        internal._state.connection.id = "conn-1";
        internal._state.storage.state = StorageState.Synced;
        internal._state.webSocket = {
            readyState: WebSocket.OPEN,
            send() {},
        };
        internal._usersManager.setMyself({
            connectionId: "conn-1",
            data: { id: "ada" },
            kind: "user",
            presence: { selectionId: null },
        });
        room.getDoc().rebuildStorage();
        internal._observeCrdt();

        room.treaty.storage.addPrepared({ text: "first" });
        room.treaty.storage.addPrepared({ text: "second" });
        secondGate.resolve();
        await tick();

        expect(seen.value).toBeUndefined();
        expect(room.getDoc().toJson().messages).toEqual([]);

        firstGate.resolve();
        await tick();

        expect(seen.value).toEqual({ messages: ["first"] });
        expect(room.getDoc().toJson().messages).toEqual(["first", "second"]);
    });

    it("skips a prepared write after storage unloads", async () => {
        const gate = deferred<void>();
        const local = createTreaty({ user, presence, storage });
        const addPrepared = local.procedure.storage
            .input(z.object({ text: z.string() }))
            .prepare(async ({ text }) => {
                await gate.promise;

                return text.toUpperCase();
            })
            .resolve((_input, { storage: docStorage }, loaded) => {
                docStorage.messages.push([loaded]);
            });
        const preparedTreaty = local.router({ addPrepared });
        const sent: { type: string }[] = [];
        const room = new PluvRoom<{
            io: any;
            treaty: typeof preparedTreaty;
            presence: typeof preparedTreaty.presence;
            metadata: undefined;
            storage: typeof preparedTreaty.storage;
        }>("client-prepare-unload", {
            authEndpoint: () => "",
            limits: {},
            presence: preparedTreaty.presence,
            storage: preparedTreaty.storage,
            treaty: preparedTreaty,
            initialPresence: { selectionId: null },
            initialStorage: { messages: [] },
        });
        const internal = room as unknown as {
            _observeCrdt: () => void;
            _state: {
                connection: { id: string | null; state: string };
                storage: { state: string };
                webSocket: {
                    close: () => void;
                    readyState: number;
                    send: (data: string) => void;
                } | null;
            };
            _usersManager: { setMyself: (params: any) => void };
        };

        internal._state.connection.id = "conn-1";
        internal._state.connection.state = ConnectionState.Open;
        internal._state.storage.state = StorageState.Synced;
        internal._state.webSocket = {
            readyState: WebSocket.OPEN,
            close() {},
            send(data: string) {
                sent.push(JSON.parse(data) as { type: string });
            },
        };
        internal._usersManager.setMyself({
            connectionId: "conn-1",
            data: { id: "ada" },
            kind: "user",
            presence: { selectionId: null },
        });
        room.getDoc().rebuildStorage();
        internal._observeCrdt();

        room.treaty.storage.addPrepared({ text: "hello" });
        await tick();
        await room.disconnect();

        expect(room.getStorageLoaded()).toBe(false);

        gate.resolve();
        await tick();

        expect(sent.filter((message) => message.type === "$updateStorage")).toEqual([]);
        expect(room.getDoc().toJson()).not.toEqual({ messages: ["HELLO"] });
    });

    it("gives resolve the presence from the call", async () => {
        const gate = deferred<void>();
        let seen: string | null | undefined;
        const local = createTreaty({ user, presence, storage });
        const addPrepared = local.procedure.storage
            .input(z.object({ text: z.string() }))
            .prepare(async ({ text }) => {
                await gate.promise;

                return text;
            })
            .resolve((_input, { presence: current, storage: docStorage }, loaded) => {
                seen = current.selectionId;
                docStorage.messages.push([loaded]);
            });
        const preparedTreaty = local.router({ addPrepared });
        const room = new PluvRoom<{
            io: any;
            treaty: typeof preparedTreaty;
            presence: typeof preparedTreaty.presence;
            metadata: undefined;
            storage: typeof preparedTreaty.storage;
        }>("client-prepare-presence", {
            authEndpoint: () => "",
            limits: {},
            presence: preparedTreaty.presence,
            storage: preparedTreaty.storage,
            treaty: preparedTreaty,
            initialPresence: { selectionId: null },
            initialStorage: { messages: [] },
        });
        const internal = room as unknown as {
            _observeCrdt: () => void;
            _state: {
                connection: { id: string | null };
                storage: { state: string };
                webSocket: { readyState: number; send: (data: string) => void } | null;
            };
            _usersManager: { setMyself: (params: any) => void };
        };

        internal._state.connection.id = "conn-1";
        internal._state.storage.state = StorageState.Synced;
        internal._state.webSocket = {
            readyState: WebSocket.OPEN,
            send() {},
        };
        internal._usersManager.setMyself({
            connectionId: "conn-1",
            data: { id: "ada" },
            kind: "user",
            presence: { selectionId: null },
        });
        room.getDoc().rebuildStorage();
        internal._observeCrdt();

        room.treaty.storage.addPrepared({ text: "hello" });
        await tick();
        await room.updateMyPresence({ selectionId: "item-9" });

        expect(room.getMyPresence()).toEqual({ selectionId: "item-9" });

        gate.resolve();
        await tick();

        expect(seen).toBeNull();
    });
});

describe("MockedRoom treaty invoke", () => {
    const createRoom = () => {
        const room = new MockedRoom<TestDefs>("mocked", {
            initialPresence: { selectionId: null },
            initialStorage: { messages: [] },
            presence: treaty.presence,
            storage: treaty.storage,
            treaty,
        });

        room.getDoc().rebuildStorage();

        return room;
    };

    it("applies presence procedures through updateMyPresence", async () => {
        const room = createRoom();

        seedMyself(room);
        await room.treaty.presence.select({ id: "item-1" });

        expect(room.getMyPresence()).toEqual({ selectionId: "item-1" });
    });

    it("throws on invalid presence input", async () => {
        const room = createRoom();

        seedMyself(room);

        await expect(room.treaty.presence.select({ id: 1 as never })).rejects.toThrow();
    });

    it("mutates storage inside transact unless opted out", () => {
        const room = createRoom();

        seedMyself(room);

        const transact = vi.spyOn(room, "transact");

        room.treaty.storage.addMessage({ text: "hello" });

        expect(transact).toHaveBeenCalled();
        expect(room.getDoc().toJson().messages).toEqual(["hello"]);
        expect(room.canUndo()).toBe(true);

        transact.mockClear();
        room.undo();
        room.treaty.storage.rawPush({ text: "raw" });

        expect(transact).not.toHaveBeenCalled();
        expect(room.getDoc().toJson().messages).toEqual(["raw"]);
    });

    it("skips a prepared write when storage is no longer loaded", async () => {
        const gate = deferred<void>();
        const local = createTreaty({ user, presence, storage });
        const addPrepared = local.procedure.storage
            .input(z.object({ text: z.string() }))
            .prepare(async ({ text }) => {
                await gate.promise;

                return text.toUpperCase();
            })
            .resolve((_input, { storage: docStorage }, loaded) => {
                docStorage.messages.push([loaded]);
            });
        const preparedTreaty = local.router({ addPrepared });
        const room = new MockedRoom<{
            io: any;
            treaty: typeof preparedTreaty;
            presence: typeof preparedTreaty.presence;
            metadata: undefined;
            storage: typeof preparedTreaty.storage;
        }>("mocked-prepare-unload", {
            initialPresence: { selectionId: null },
            initialStorage: { messages: [] },
            presence: preparedTreaty.presence,
            storage: preparedTreaty.storage,
            treaty: preparedTreaty,
        });

        room.getDoc().rebuildStorage();
        seedMyself(room as unknown as MockedRoom<TestDefs>);

        const loaded = vi.spyOn(room, "getStorageLoaded").mockReturnValue(true);

        room.treaty.storage.addPrepared({ text: "hello" });
        await tick();
        loaded.mockReturnValue(false);
        gate.resolve();
        await tick();

        expect(room.getDoc().toJson().messages).toEqual([]);
    });

    it("commits prepared writes in call order", async () => {
        const firstGate = deferred<void>();
        const secondGate = deferred<void>();
        const seen: { value?: unknown } = {};
        const local = createTreaty({ user, presence, storage });
        const addPrepared = local.procedure.storage
            .input(z.object({ text: z.string() }))
            .prepare(async ({ text }, { getStorageJson }) => {
                if (text === "second") seen.value = await getStorageJson();

                await (text === "first" ? firstGate.promise : secondGate.promise);

                return text;
            })
            .resolve((_input, { storage: docStorage }, loaded) => {
                docStorage.messages.push([loaded]);
            });
        const preparedTreaty = local.router({ addPrepared });
        const room = new MockedRoom<{
            io: any;
            treaty: typeof preparedTreaty;
            presence: typeof preparedTreaty.presence;
            metadata: undefined;
            storage: typeof preparedTreaty.storage;
        }>("mocked-prepare-order", {
            initialPresence: { selectionId: null },
            initialStorage: { messages: [] },
            presence: preparedTreaty.presence,
            storage: preparedTreaty.storage,
            treaty: preparedTreaty,
        });

        room.getDoc().rebuildStorage();
        seedMyself(room as unknown as MockedRoom<TestDefs>);
        (
            room as unknown as { _state: { connection: { id: string | null } } }
        )._state.connection.id = "mocked";

        room.treaty.storage.addPrepared({ text: "first" });
        room.treaty.storage.addPrepared({ text: "second" });
        secondGate.resolve();
        await tick();

        expect(seen.value).toBeUndefined();
        expect(room.getDoc().toJson().messages).toEqual([]);

        firstGate.resolve();
        await tick();

        expect(seen.value).toEqual({ messages: ["first"] });
        expect(room.getDoc().toJson().messages).toEqual(["first", "second"]);
    });

    it("gives resolve the presence from the call", async () => {
        const gate = deferred<void>();
        let seen: string | null | undefined;
        const local = createTreaty({ user, presence, storage });
        const addPrepared = local.procedure.storage
            .input(z.object({ text: z.string() }))
            .prepare(async ({ text }) => {
                await gate.promise;

                return text;
            })
            .resolve((_input, { presence: current, storage: docStorage }, loaded) => {
                seen = current.selectionId;
                docStorage.messages.push([loaded]);
            });
        const preparedTreaty = local.router({ addPrepared });
        const room = new MockedRoom<{
            io: any;
            treaty: typeof preparedTreaty;
            presence: typeof preparedTreaty.presence;
            metadata: undefined;
            storage: typeof preparedTreaty.storage;
        }>("mocked-prepare-presence", {
            initialPresence: { selectionId: null },
            initialStorage: { messages: [] },
            presence: preparedTreaty.presence,
            storage: preparedTreaty.storage,
            treaty: preparedTreaty,
        });

        room.getDoc().rebuildStorage();
        seedMyself(room as unknown as MockedRoom<TestDefs>);

        room.treaty.storage.addPrepared({ text: "hello" });
        await tick();
        room.updateMyPresence({ selectionId: "item-9" });

        expect(room.getMyPresence()).toEqual({ selectionId: "item-9" });

        gate.resolve();
        await tick();

        expect(seen).toBeNull();
    });

    it("throws on unknown storage procedure names", () => {
        const room = createRoom();

        seedMyself(room);

        expect(() =>
            (room.treaty.storage as (name: string, data: unknown) => void)("missing", {
                text: "x",
            }),
        ).toThrow('Unknown storage procedure "missing"');
    });

    it("can enter as an operator and keep occupant-only defaults", async () => {
        const operator = {
            id: "staff-1",
            name: "Ada",
            imageUrl: null,
        };
        const room = new MockedRoom<TestDefs>("mocked-operator", {
            initialPresence: { selectionId: null },
            initialStorage: { messages: [] },
            myself: {
                data: { id: "owner:staff-1" },
                kind: "operator",
                operator,
            },
            presence: treaty.presence,
            storage: treaty.storage,
            treaty,
        });
        const internals = room as unknown as {
            _usersManager: { addConnection: (params: any) => void };
        };

        internals._usersManager.addConnection({
            connectionId: "ada-tab",
            data: { id: "ada" },
            kind: "user",
            presence: { selectionId: null },
        });

        expect(room.getMyself()).toEqual({
            data: { id: "owner:staff-1" },
            kind: "operator",
            operator: { id: "staff-1", name: "Ada", imageUrl: null },
            presence: { selectionId: null },
        });
        expect(room.getOthers()).toHaveLength(1);
        expect(room.getOthers({ kinds: ["operator"] })).toHaveLength(0);
        expect(room.getRoomStats()).toEqual({ connectionCount: 1, userCount: 1 });
        expect(room.getRoomStats({ kinds: ["operator"] })).toEqual({
            connectionCount: 1,
            userCount: 1,
        });
        expect(room.getRoomStats({ kinds: ["user", "operator"] })).toEqual({
            connectionCount: 2,
            userCount: 2,
        });
        await expect(room.listUsers()).resolves.toMatchObject({
            success: true,
            users: [{ data: { id: "ada" } }],
        });

        await room.treaty.presence.select({ id: "item" });

        expect(room.getMyPresence()).toEqual({ selectionId: "item" });
    });

    it("waits for an async presence resolver before applying the patch", async () => {
        const gate = deferred<void>();
        const local = createTreaty({ user, presence, storage });
        const selectPresence = local.procedure.presence
            .input(z.object({ id: z.string().nullable() }))
            .resolve(async ({ id }) => {
                await gate.promise;

                return { selectionId: id };
            });
        const asyncTreaty = local.router({ select: selectPresence });
        const room = new MockedRoom("mocked-async-presence", {
            initialPresence: { selectionId: null },
            initialStorage: { messages: [] },
            myself: { data: { id: "ada" } },
            presence: asyncTreaty.presence,
            storage: asyncTreaty.storage,
            treaty: asyncTreaty,
        });
        const pending = room.treaty.presence.select({ id: "item-1" });

        await tick();

        expect(room.getMyPresence()).toEqual({ selectionId: null });

        gate.resolve();
        await pending;

        expect(room.getMyPresence()).toEqual({ selectionId: "item-1" });
    });

    it("drops an older async presence patch when a newer call finishes first", async () => {
        const firstGate = deferred<void>();
        const secondGate = deferred<void>();
        let calls = 0;
        const local = createTreaty({ user, presence, storage });
        const selectPresence = local.procedure.presence
            .input(z.object({ id: z.string().nullable() }))
            .resolve(async ({ id }) => {
                calls += 1;
                await (calls === 1 ? firstGate.promise : secondGate.promise);

                return { selectionId: id };
            });
        const asyncTreaty = local.router({ select: selectPresence });
        const room = new MockedRoom("mocked-async-presence-order", {
            initialPresence: { selectionId: null },
            initialStorage: { messages: [] },
            myself: { data: { id: "ada" } },
            presence: asyncTreaty.presence,
            storage: asyncTreaty.storage,
            treaty: asyncTreaty,
        });
        const first = room.treaty.presence.select({ id: "old" });
        const second = room.treaty.presence.select({ id: "new" });

        await tick();
        secondGate.resolve();
        await second;

        expect(room.getMyPresence()).toEqual({ selectionId: "new" });

        firstGate.resolve();
        await first;

        expect(room.getMyPresence()).toEqual({ selectionId: "new" });
    });

    it("rejects when an async presence resolver rejects", async () => {
        const local = createTreaty({ user, presence, storage });
        const selectPresence = local.procedure.presence
            .input(z.object({ id: z.string().nullable() }))
            .resolve(async () => {
                throw new Error("presence failed");
            });
        const asyncTreaty = local.router({ select: selectPresence });
        const room = new MockedRoom("mocked-async-presence-fail", {
            initialPresence: { selectionId: null },
            initialStorage: { messages: [] },
            myself: { data: { id: "ada" } },
            presence: asyncTreaty.presence,
            storage: asyncTreaty.storage,
            treaty: asyncTreaty,
        });

        await expect(room.treaty.presence.select({ id: "item-1" })).rejects.toThrow(
            "presence failed",
        );
        expect(room.getMyPresence()).toEqual({ selectionId: null });
    });

    it("runs server procedures through the local treaty on MockedRoom", async () => {
        const room = createRoom();

        seedMyself(room);

        await expect(room.server.presence.select({ id: "item-1" })).resolves.toEqual({
            selectionId: "item-1",
        });
        await room.server.storage.addMessage({ text: "hello" });

        expect(room.getDoc().toJson().messages).toEqual(["hello"]);
    });
});

describe("PluvRoom.server wire", () => {
    const open = (room: PluvRoom<TestDefs>) => {
        const sent: string[] = [];
        const internals = room as unknown as {
            _onMessage: (event: { data: string }) => void;
            _state: {
                connection: { id: string | null; state: ConnectionState };
                storage: { state: StorageState };
                webSocket: { readyState: number; send: (data: string) => void } | null;
            };
            _usersManager: {
                beginLocalPresenceWrite: () => void;
                setMyself: (params: unknown) => void;
            };
        };

        internals._state.connection.id = "conn-1";
        internals._state.connection.state = ConnectionState.Open;
        internals._state.storage.state = StorageState.Synced;
        internals._state.webSocket = {
            readyState: WebSocket.OPEN,
            send(data: string) {
                sent.push(data);
            },
        };
        internals._usersManager.setMyself({
            connectionId: "conn-1",
            data: { id: "ada" },
            kind: "user",
            presence: { selectionId: null },
        });

        return { internals, sent };
    };

    it("correlates a presence reply and rejects a failed storage reply", async () => {
        const room = new PluvRoom<TestDefs>("server-wire", {
            authEndpoint: () => "",
            limits: {},
            presence: treaty.presence,
            storage: treaty.storage,
            treaty,
            initialPresence: { selectionId: null },
            initialStorage: { messages: [] },
        });
        const { internals, sent } = open(room);
        const pending = room.server.presence.select({ id: "item-1" });

        await tick();

        const request = JSON.parse(sent[0] ?? "{}") as {
            data: { requestId: string };
            type: string;
        };

        expect(request.type).toBe("$invokePresenceProcedure");
        internals._onMessage({
            data: JSON.stringify({
                type: "$presenceProcedureResult",
                data: {
                    requestId: request.data.requestId,
                    success: true,
                    presence: { selectionId: "item-1" },
                    seq: { presence: 1 },
                },
            }),
        });

        await expect(pending).resolves.toEqual({ selectionId: "item-1" });

        const storageCall = room.server.storage.addMessage({ text: "hello" });

        await tick();

        const storageRequest = JSON.parse(sent[1] ?? "{}") as {
            data: { requestId: string };
        };

        internals._onMessage({
            data: JSON.stringify({
                type: "$storageProcedureResult",
                data: {
                    requestId: storageRequest.data.requestId,
                    success: false,
                    error: { message: 'Unknown storage procedure "addMessage"' },
                },
            }),
        });

        await expect(storageCall).rejects.toThrow(/Unknown storage procedure/);
    });

    it("syncs getMyPresence from the result when an own $presenceUpdated echo is dropped", async () => {
        const room = new PluvRoom<TestDefs>("server-presence-echo", {
            authEndpoint: () => "",
            limits: {},
            presence: treaty.presence,
            storage: treaty.storage,
            treaty,
            initialPresence: { selectionId: null },
            initialStorage: { messages: [] },
        });
        const { internals, sent } = open(room);

        internals._usersManager.beginLocalPresenceWrite();
        internals._usersManager.beginLocalPresenceWrite();

        const pending = room.server.presence.select({ id: "item-1" });

        await tick();

        const request = JSON.parse(sent[0] ?? "{}") as {
            data: { requestId: string };
        };

        internals._onMessage({
            data: JSON.stringify({
                type: "$presenceUpdated",
                connectionId: "conn-1",
                data: {
                    user: { id: "ada" },
                    session: {
                        presence: { selectionId: "stale-echo" },
                        seq: { presence: 99 },
                        kind: "user",
                        operator: null,
                    },
                },
            }),
        });

        expect(room.getMyPresence()).toEqual({ selectionId: null });

        internals._onMessage({
            data: JSON.stringify({
                type: "$presenceProcedureResult",
                data: {
                    requestId: request.data.requestId,
                    success: true,
                    presence: { selectionId: "item-1" },
                    seq: { presence: 100 },
                },
            }),
        });

        await expect(pending).resolves.toEqual({ selectionId: "item-1" });
        expect(room.getMyPresence()).toEqual({ selectionId: "item-1" });
    });

    it("does not sync getMyPresence from a late presence result after timeout", async () => {
        vi.useFakeTimers();

        try {
            const room = new PluvRoom<TestDefs>("server-presence-late", {
                authEndpoint: () => "",
                limits: {},
                presence: treaty.presence,
                storage: treaty.storage,
                treaty,
                initialPresence: { selectionId: null },
                initialStorage: { messages: [] },
            });
            const { internals, sent } = open(room);
            const pending = room.server.presence.select({ id: "late-item" });

            await vi.advanceTimersByTimeAsync(0);

            const request = JSON.parse(sent[0] ?? "{}") as {
                data: { requestId: string };
            };

            const rejection = expect(pending).rejects.toThrow(/timed out/);

            await vi.advanceTimersByTimeAsync(10_001);
            await rejection;
            expect(room.getMyPresence()).toEqual({ selectionId: null });

            internals._onMessage({
                data: JSON.stringify({
                    type: "$presenceProcedureResult",
                    data: {
                        requestId: request.data.requestId,
                        success: true,
                        presence: { selectionId: "late-item" },
                        seq: { presence: 1 },
                    },
                }),
            });

            expect(room.getMyPresence()).toEqual({ selectionId: null });
        } finally {
            vi.useRealTimers();
        }
    });

    it("does not rewind getMyPresence when the result seq is older than local", async () => {
        const room = new PluvRoom<TestDefs>("server-presence-stale-seq", {
            authEndpoint: () => "",
            limits: {},
            presence: treaty.presence,
            storage: treaty.storage,
            treaty,
            initialPresence: { selectionId: null },
            initialStorage: { messages: [] },
        });
        const { internals, sent } = open(room);

        internals._onMessage({
            data: JSON.stringify({
                type: "$presenceUpdated",
                connectionId: "conn-1",
                data: {
                    user: { id: "ada" },
                    session: {
                        presence: { selectionId: "newer" },
                        seq: { presence: 10 },
                        kind: "user",
                        operator: null,
                    },
                },
            }),
        });

        expect(room.getMyPresence()).toEqual({ selectionId: "newer" });

        const pending = room.server.presence.select({ id: "stale" });

        await tick();

        const request = JSON.parse(sent[0] ?? "{}") as {
            data: { requestId: string };
        };

        internals._onMessage({
            data: JSON.stringify({
                type: "$presenceProcedureResult",
                data: {
                    requestId: request.data.requestId,
                    success: true,
                    presence: { selectionId: "stale" },
                    seq: { presence: 5 },
                },
            }),
        });

        await expect(pending).resolves.toEqual({ selectionId: "stale" });
        expect(room.getMyPresence()).toEqual({ selectionId: "newer" });
    });

    it("does not replace a local edit when the result seq matches the applied echo", async () => {
        const room = new PluvRoom<TestDefs>("server-presence-equal-seq", {
            authEndpoint: () => "",
            limits: {},
            presence: treaty.presence,
            storage: treaty.storage,
            treaty,
            initialPresence: { selectionId: null },
            initialStorage: { messages: [] },
        });
        const { internals, sent } = open(room);
        const pending = room.server.presence.select({ id: "from-procedure" });

        await tick();

        const request = JSON.parse(sent[0] ?? "{}") as {
            data: { requestId: string };
        };

        internals._onMessage({
            data: JSON.stringify({
                type: "$presenceUpdated",
                connectionId: "conn-1",
                data: {
                    user: { id: "ada" },
                    session: {
                        presence: { selectionId: "from-echo" },
                        seq: { presence: 2 },
                        kind: "user",
                        operator: null,
                    },
                },
            }),
        });

        expect(room.getMyPresence()).toEqual({ selectionId: "from-echo" });

        (
            internals._usersManager as unknown as {
                updateMyPresence: (patch: { selectionId: string }) => void;
            }
        ).updateMyPresence({ selectionId: "local-after-echo" });

        expect(room.getMyPresence()).toEqual({ selectionId: "local-after-echo" });

        internals._onMessage({
            data: JSON.stringify({
                type: "$presenceProcedureResult",
                data: {
                    requestId: request.data.requestId,
                    success: true,
                    presence: { selectionId: "from-procedure" },
                    seq: { presence: 2 },
                },
            }),
        });

        await expect(pending).resolves.toEqual({ selectionId: "from-procedure" });
        expect(room.getMyPresence()).toEqual({ selectionId: "local-after-echo" });
    });

    it("throws before sending when the room is not connected", async () => {
        const room = new PluvRoom<TestDefs>("server-offline", {
            authEndpoint: () => "",
            limits: {},
            presence: treaty.presence,
            storage: treaty.storage,
            treaty,
            initialPresence: { selectionId: null },
            initialStorage: { messages: [] },
        });

        await expect(room.server.presence.select({ id: null })).rejects.toThrow(/not connected/);
    });
});
