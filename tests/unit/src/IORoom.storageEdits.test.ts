import { manageSessions, type StorageHistoryCursor } from "@pluv/io";
import { json } from "@pluv/crdt/schema";
import { y } from "@pluv/crdt-yjs/schema";
import { createTreaty } from "@pluv/treaty";
import {
    applyUpdate,
    Doc as YDoc,
    encodeStateAsUpdate,
    encodeStateVector,
    mergeUpdates,
    parseUpdateMeta,
} from "yjs";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
    createAuthorizedIO,
    deferred,
    registerAuthorized,
    TestPersistence,
    TestPlatform,
    TestSocket,
    testAuthorizeUser,
    tick,
    waitForStorageSnapshot,
} from "./__utils__";

const presence = z.object({
    selectionId: z.string().nullable(),
});
const storage = y.schema({
    messages: y.yArray(json.string()),
});
const t = createTreaty({
    user: testAuthorizeUser,
    presence,
    storage,
});
const addMessage = t.procedure.storage
    .input(z.object({ text: z.string() }))
    .resolve(({ text }, { storage: docStorage }) => {
        docStorage.messages.push([text]);
    });
const treaty = t.router({ addMessage });

type Edit = {
    kind: "base" | "edit";
    operator?: { id: string } | null;
    procedure?: string | null;
    seq: number;
    stateVector?: string;
    update: string;
    user?: { id: string } | null;
    version?: readonly (readonly [string, number])[];
};

const endClocks = (update: string): (readonly [string, number])[] =>
    [...parseUpdateMeta(Buffer.from(update, "base64")).to.entries()]
        .map(([id, clock]) => [String(id), clock] as const)
        .toSorted((left, right) => (left[0] < right[0] ? -1 : left[0] > right[0] ? 1 : 0));

const savedDocument = (): string => {
    const doc = storage.getInitialized({ messages: ["saved"] });
    const update = doc.getEncodedState();

    doc.destroy();

    return update;
};

const messagesFrom = (updates: readonly string[]): string[] => {
    const doc = new YDoc();

    for (const update of updates) {
        applyUpdate(doc, Buffer.from(update, "base64"));
    }

    const messages = doc.getArray("messages").toJSON() as string[];

    doc.destroy();

    return messages;
};

const incremental = (write: (doc: YDoc) => void): string => {
    const doc = new YDoc();
    const before = encodeStateVector(doc);

    write(doc);

    const update = Buffer.from(encodeStateAsUpdate(doc, before)).toString("base64");

    doc.destroy();

    return update;
};

const pair = (): { first: string; second: string } => {
    const doc = new YDoc();
    const beforeFirst = encodeStateVector(doc);

    doc.getArray("messages").push(["first"]);

    const first = Buffer.from(encodeStateAsUpdate(doc, beforeFirst)).toString("base64");
    const beforeSecond = encodeStateVector(doc);

    doc.getArray("messages").push(["second"]);

    const second = Buffer.from(encodeStateAsUpdate(doc, beforeSecond)).toString("base64");

    doc.destroy();

    return { first, second };
};

/** One peer can land while the other client's later bytes stay pending. */
const partial = (): { earlier: string; rest: string } => {
    const origin = new YDoc();
    const beforeEarlier = encodeStateVector(origin);

    origin.getArray("messages").push(["first"]);

    const earlier = Buffer.from(encodeStateAsUpdate(origin, beforeEarlier)).toString("base64");
    const beforeRest = encodeStateVector(origin);

    origin.getArray("messages").push(["second"]);

    const rest = encodeStateAsUpdate(origin, beforeRest);

    origin.destroy();

    const peer = new YDoc();

    peer.getArray("messages").push(["peer"]);

    const merged = Buffer.from(mergeUpdates([rest, encodeStateAsUpdate(peer)])).toString("base64");

    peer.destroy();

    return { earlier, rest: merged };
};

/** Three updates from one client. The later two cannot apply before the first. */
const pendingChain = (): { first: string; second: string; third: string } => {
    const doc = new YDoc();
    const take = (text: string): string => {
        const before = encodeStateVector(doc);
        doc.getArray("messages").push([text]);

        return Buffer.from(encodeStateAsUpdate(doc, before)).toString("base64");
    };
    const first = take("one");
    const second = take("two");
    const third = take("three");

    doc.destroy();

    return { first, second, third };
};

const send = async (
    room: { onMessage: (socket: TestSocket) => (event: { data: string }) => Promise<void> },
    socket: TestSocket,
    type: string,
    data: unknown,
): Promise<void> => {
    await room.onMessage(socket)({ data: JSON.stringify({ type, data }) });
};

const initialize = async (
    room: { onMessage: (socket: TestSocket) => (event: { data: string }) => Promise<void> },
    socket: TestSocket,
    update: string | null = null,
): Promise<void> => {
    await send(room, socket, "$initializeSession", {
        presence: { selectionId: null },
        update,
    });
};

describe("IORoom storage edits", () => {
    it("emits a prepared resolve with its actor, in call order of the bytes", async () => {
        const batches: Edit[][] = [];
        const gate = deferred<void>();
        const local = createTreaty({ user: testAuthorizeUser, presence, storage });
        const addPrepared = local.procedure.storage
            .input(z.object({ text: z.string() }))
            .prepare(async () => {
                await gate.promise;

                return "loaded";
            })
            .resolve((_input, { storage: docStorage }, loaded) => {
                docStorage.messages.push([loaded]);
            });
        const preparedTreaty = local.router({ addPrepared });
        const io = createAuthorizedIO({ treaty: preparedTreaty });
        const server = io.server({
            getInitialStorage: () => null,
            onStorageEdits: (event) => {
                batches.push([...event.changes]);
            },
        });
        const room = manageSessions(server.createRoom("storage-edits-prepare"));
        const socket = new TestSocket("session-1");

        await registerAuthorized(room, socket, { io });
        await initialize(room, socket);

        const pending = room
            .__experimental_storage({ senderId: socket.id })
            .addPrepared({ text: "hello" });

        await tick();
        expect(batches).toEqual([]);

        gate.resolve();
        await pending;
        await waitForStorageSnapshot();

        expect(batches).toHaveLength(1);
        expect(batches[0]?.map((change) => change.procedure)).toEqual(["addPrepared"]);
        expect(batches[0]?.map((change) => change.user)).toEqual([{ id: "session-1" }]);
        expect(messagesFrom(batches[0]?.map((change) => change.update) ?? [])).toEqual(["loaded"]);
    });

    it("emits an out-of-order update after the earlier one, lower clock first", async () => {
        const batches: Edit[][] = [];
        const { first, second } = pair();
        const io = createAuthorizedIO({ treaty });
        const server = io.server({
            getInitialStorage: () => null,
            onStorageEdits: (event) => {
                batches.push([...event.changes]);
            },
        });
        const room = manageSessions(server.createRoom("storage-edits-order"));
        const socket = new TestSocket("session-1");

        await registerAuthorized(room, socket, { io });
        await initialize(room, socket);
        await send(room, socket, "$updateStorage", { origin: null, update: second });
        await send(room, socket, "$updateStorage", {
            origin: null,
            update: first,
            procedure: "addMessage",
        });
        await waitForStorageSnapshot();

        const changes = batches.flat();

        expect(changes.map((change) => change.procedure)).toEqual(["addMessage", null]);
        expect(messagesFrom(changes.map((change) => change.update))).toEqual(["first", "second"]);
    });

    it("keeps a partial apply until the reserved update is covered", async () => {
        const batches: Edit[][] = [];
        const { earlier, rest } = partial();
        const io = createAuthorizedIO({ treaty });
        const server = io.server({
            getInitialStorage: () => null,
            onStorageEdits: (event) => {
                batches.push([...event.changes]);
            },
        });
        const room = manageSessions(server.createRoom("storage-edits-partial"));
        const socket = new TestSocket("session-1");

        await registerAuthorized(room, socket, { io });
        await initialize(room, socket);
        await send(room, socket, "$updateStorage", {
            origin: null,
            procedure: "addMessage",
            update: rest,
        });
        await waitForStorageSnapshot();

        expect(batches.flat()).toEqual([]);

        await send(room, socket, "$updateStorage", {
            origin: null,
            procedure: "addMessage",
            update: earlier,
        });
        await waitForStorageSnapshot();

        const changes = batches.flat();

        expect(changes.map((change) => change.procedure)).toEqual(["addMessage", "addMessage"]);
        expect(changes.map((change) => change.user)).toEqual([
            { id: "session-1" },
            { id: "session-1" },
        ]);
        expect(messagesFrom(changes.map((change) => change.update)).toSorted()).toEqual([
            "first",
            "peer",
            "second",
        ]);
    });

    it("drops a partial update when the room closes before it is covered", async () => {
        const batches: Edit[][] = [];
        const { rest } = partial();
        const persistence = new TestPersistence();
        const io = createAuthorizedIO({
            platform: () => new TestPlatform({ persistence }),
            treaty,
        });
        const server = io.server({
            getInitialStorage: () => null,
            onStorageEdits: (event) => {
                batches.push([...event.changes]);
            },
        });
        const room = manageSessions(server.createRoom("storage-edits-partial-destroy"));
        const socket = new TestSocket("session-1");

        await registerAuthorized(room, socket, { io });
        await initialize(room, socket);
        await send(room, socket, "$updateStorage", {
            origin: null,
            procedure: "addMessage",
            update: rest,
        });
        await room.evictAll();

        const stored = await persistence.getStorageState("storage-edits-partial-destroy");

        expect(batches.flat()).toEqual([]);
        expect(messagesFrom([stored ?? ""])).toEqual(["peer"]);
    });

    it("drops waiting updates past the document size limit", async () => {
        const batches: Edit[][] = [];
        const { first, second, third } = pendingChain();
        const cap = Math.max(first.length, second.length, third.length);
        const io = createAuthorizedIO({
            limits: { storageMaxSize: cap },
            treaty,
        });
        const server = io.server({
            getInitialStorage: () => null,
            onStorageEdits: (event) => {
                batches.push([...event.changes]);
            },
        });
        const room = manageSessions(server.createRoom("storage-edits-cap"));
        const socket = new TestSocket("session-1");

        await registerAuthorized(room, socket, { io });
        await initialize(room, socket);
        await send(room, socket, "$updateStorage", { origin: null, update: second });
        await send(room, socket, "$updateStorage", { origin: null, update: third });
        await send(room, socket, "$updateStorage", {
            origin: null,
            procedure: "addMessage",
            update: first,
        });
        await waitForStorageSnapshot();

        const updates = batches.flat().map((change) => change.update);

        // `third` is still waiting when `first` arrives, and that apply covers it.
        // `second` was dropped on the earlier run, while it was still waiting.
        expect(updates).toContain(first);
        expect(updates).toContain(third);
        expect(updates).not.toContain(second);
        expect(batches.flat().map((change) => change.kind)).toEqual(["edit", "edit"]);
        expect(batches.flat().map((change) => change.seq)).toEqual([1, 2]);
    });

    it("reports a storage update that is not readable", async () => {
        const batches: Edit[][] = [];
        const update = incremental((doc) => {
            doc.getArray("messages").push(["after"]);
        });
        const io = createAuthorizedIO({ treaty });
        const server = io.server({
            getInitialStorage: () => null,
            onStorageEdits: (event) => {
                batches.push([...event.changes]);
            },
        });
        const room = manageSessions(server.createRoom("storage-edits-malformed"));
        const socket = new TestSocket("session-1");

        await registerAuthorized(room, socket, { io });
        await initialize(room, socket);
        await send(room, socket, "$updateStorage", {
            origin: null,
            update: Buffer.from("garbage").toString("base64"),
        });

        expect(socket.messages.find((message) => message.type === "$error")?.data.message).toMatch(
            /Unexpected end of array/,
        );

        await send(room, socket, "$updateStorage", { origin: null, update });
        await waitForStorageSnapshot();

        const changes = batches.flat();

        expect(changes.map((change) => change.user)).toEqual([{ id: "session-1" }]);
        expect(messagesFrom(changes.map((change) => change.update))).toEqual(["after"]);
    });

    it("emits a duplicate apply once it is covered", async () => {
        const batches: Edit[][] = [];
        const update = incremental((doc) => {
            doc.getArray("messages").push(["once"]);
        });
        const io = createAuthorizedIO({ treaty });
        const server = io.server({
            getInitialStorage: () => null,
            onStorageEdits: (event) => {
                batches.push([...event.changes]);
            },
        });
        const room = manageSessions(server.createRoom("storage-edits-duplicate"));
        const socket = new TestSocket("session-1");

        await registerAuthorized(room, socket, { io });
        await initialize(room, socket);
        await send(room, socket, "$updateStorage", { origin: null, update });
        await send(room, socket, "$updateStorage", { origin: null, update });
        await waitForStorageSnapshot();

        const changes = batches.flat();

        expect(changes).toHaveLength(2);
        expect(changes[0]?.update).toBe(update);
        expect(changes[1]?.update).toBe(update);
        expect(changes.map((change) => change.kind)).toEqual(["edit", "edit"]);
        expect(changes.map((change) => change.seq)).toEqual([1, 2]);
        expect(messagesFrom(changes.map((change) => change.update))).toEqual(["once"]);
    });

    it("does not attribute a write that happens after await", async () => {
        const batches: Edit[][] = [];
        const gate = deferred<void>();
        const io = createAuthorizedIO({ treaty });
        const server = io.server({
            getInitialStorage: () => null,
            onStorageEdits: (event) => {
                batches.push([...event.changes]);
            },
            router: io.router({
                write: io.procedure.broadcast(async (_input, { doc }) => {
                    await gate.promise;
                    doc.get("messages").push(["later"]);

                    return {};
                }),
            }),
        });
        const room = manageSessions(server.createRoom("storage-edits-await"));
        const socket = new TestSocket("session-1");

        await registerAuthorized(room, socket, { io });
        await initialize(room, socket);

        const pending = send(room, socket, "write", {});

        await tick();
        gate.resolve();
        await pending;
        await waitForStorageSnapshot();

        expect(batches.flat().map((change) => change.user)).toEqual([null]);
        expect(messagesFrom(batches.flat().map((change) => change.update))).toEqual(["later"]);
    });

    it("flushes waiting edits when the room is destroyed", async () => {
        const batches: Edit[][] = [];
        const update = incremental((doc) => {
            doc.getArray("messages").push(["seed"]);
        });
        const io = createAuthorizedIO({ treaty });
        const server = io.server({
            getInitialStorage: () => null,
            onStorageEdits: (event) => {
                batches.push([...event.changes]);
            },
        });
        const room = manageSessions(server.createRoom("storage-edits-destroy"));
        const socket = new TestSocket("session-1");

        await registerAuthorized(room, socket, { io });
        await initialize(room, socket, update);
        await room.__experimental_storage({ senderId: socket.id }).addMessage({ text: "hello" });

        expect(batches).toEqual([]);

        const started = Date.now();

        await room.evictAll();

        expect(Date.now() - started).toBeLessThan(900);
        expect(batches).toHaveLength(1);
        expect(batches[0]?.map((change) => change.procedure)).toEqual([null, "addMessage"]);
        expect(batches[0]?.map((change) => change.user)).toEqual([
            { id: "session-1" },
            { id: "session-1" },
        ]);
        expect(messagesFrom(batches[0]?.map((change) => change.update) ?? [])).toEqual([
            "seed",
            "hello",
        ]);
    });

    it("emits an array delete with its actor", async () => {
        const batches: Edit[][] = [];
        const seed = incremental((doc) => {
            doc.getArray("messages").push(["gone"]);
        });
        const local = createTreaty({ user: testAuthorizeUser, presence, storage });
        const deleteMessage = local.procedure.storage
            .input(z.object({}))
            .resolve((_input, { storage: docStorage }) => {
                docStorage.messages.delete(0, 1);
            });
        const io = createAuthorizedIO({ treaty: local.router({ deleteMessage }) });
        const server = io.server({
            getInitialStorage: () => null,
            onStorageEdits: (event) => {
                batches.push([...event.changes]);
            },
        });
        const room = manageSessions(server.createRoom("storage-edits-array-delete"));
        const socket = new TestSocket("session-1");

        await registerAuthorized(room, socket, { io });
        await initialize(room, socket, seed);
        await room.__experimental_storage({ senderId: socket.id }).deleteMessage({});
        await waitForStorageSnapshot();

        const changes = batches.flat();

        expect(changes.map((change) => change.procedure)).toEqual([null, "deleteMessage"]);
        expect(changes.map((change) => change.user)).toEqual([
            { id: "session-1" },
            { id: "session-1" },
        ]);
        expect(messagesFrom(changes.map((change) => change.update))).toEqual([]);
    });

    it("emits a text delete with its actor", async () => {
        const batches: Edit[][] = [];
        const textStorage = y.schema({ content: y.yText() });
        const seed = incremental((doc) => {
            doc.getText("content").insert(0, "hi");
        });
        const local = createTreaty({ user: testAuthorizeUser, presence, storage: textStorage });
        const deleteCharacter = local.procedure.storage
            .input(z.object({}))
            .resolve((_input, { storage: docStorage }) => {
                docStorage.content.delete(0, 1);
            });
        const io = createAuthorizedIO({ treaty: local.router({ deleteCharacter }) });
        const server = io.server({
            getInitialStorage: () => null,
            onStorageEdits: (event) => {
                batches.push([...event.changes]);
            },
        });
        const room = manageSessions(server.createRoom("storage-edits-text-delete"));
        const socket = new TestSocket("session-1");

        await registerAuthorized(room, socket, { io });
        await initialize(room, socket, seed);
        await room.__experimental_storage({ senderId: socket.id }).deleteCharacter({});
        await waitForStorageSnapshot();

        const changes = batches.flat();
        const doc = new YDoc();

        for (const change of changes) {
            applyUpdate(doc, Buffer.from(change.update, "base64"));
        }

        expect(changes.map((change) => change.procedure)).toEqual([null, "deleteCharacter"]);
        expect(changes.map((change) => change.user)).toEqual([
            { id: "session-1" },
            { id: "session-1" },
        ]);
        expect(doc.getText("content").toJSON()).toBe("i");
        doc.destroy();
    });

    it("drops a reservation from a room that was torn down", async () => {
        const batches: Edit[][] = [];
        const { first, second } = pair();
        let destroyed = false;
        const io = createAuthorizedIO({ treaty });
        const server = io.server({
            getInitialStorage: () => null,
            onRoomDestroyed: () => {
                destroyed = true;
            },
            onStorageEdits: (event) => {
                batches.push([...event.changes]);
            },
        });
        const room = manageSessions(server.createRoom("storage-edits-generation"));
        const socket = new TestSocket("session-1");
        const next = new TestSocket("session-2");

        await registerAuthorized(room, socket, { io });
        await initialize(room, socket);
        await send(room, socket, "$updateStorage", { origin: null, update: second });
        await room.evictAll();

        expect(destroyed).toBe(true);
        expect(batches.flat()).toEqual([]);

        await registerAuthorized(room, next, { io });
        await initialize(room, next);
        await send(room, next, "$updateStorage", { origin: null, update: first });
        await waitForStorageSnapshot();

        expect(messagesFrom(batches.flat().map((change) => change.update))).toEqual(["first"]);
    });

    it("emits one base for a non-empty load and continues seq after a wake", async () => {
        const batches: Edit[][] = [];
        const saved = savedDocument();
        const persistence = new TestPersistence();
        const io = createAuthorizedIO({
            platform: () => new TestPlatform({ persistence }),
            treaty,
        });
        const server = io.server({
            getInitialStorage: () => saved,
            onStorageEdits: (event) => {
                batches.push([...event.changes]);
            },
        });
        const first = manageSessions(server.createRoom("storage-edits-base"));
        const socket = new TestSocket("session-1");

        await registerAuthorized(first, socket, { io });

        const base = batches[0]?.[0];
        const loaded = new YDoc();

        applyUpdate(loaded, Buffer.from(base?.update ?? "", "base64"));

        expect(batches).toHaveLength(1);
        expect(base?.kind).toBe("base");
        expect(base?.seq).toBe(1);
        expect(messagesFrom([base?.update ?? ""])).toEqual(["saved"]);
        expect(Buffer.from(base?.stateVector ?? "", "base64")).toEqual(
            Buffer.from(encodeStateVector(loaded)),
        );
        loaded.destroy();

        await first.evictAll();

        const second = manageSessions(server.createRoom("storage-edits-base"));
        const next = new TestSocket("session-2");

        await registerAuthorized(second, next, { io });

        expect(batches).toHaveLength(1);

        await initialize(second, next);
        await second.__experimental_storage({ senderId: next.id }).addMessage({ text: "later" });
        await waitForStorageSnapshot();

        const edit = batches[1]?.[0];

        expect(batches).toHaveLength(2);
        expect(edit?.kind).toBe("edit");
        expect(edit?.seq).toBe(2);
        expect(edit?.procedure).toBe("addMessage");
        expect(edit?.user).toEqual({ id: "session-2" });
        expect(edit?.operator).toBeNull();
    });

    it("does not admit edits when the opening base fails to record", async () => {
        const batches: Edit[][] = [];
        const saved = savedDocument();
        const persistence = new (class extends TestPersistence {
            public failBase = true;

            public override setStorageHistory(
                room: string,
                cursor: StorageHistoryCursor,
            ): Promise<void> {
                if (this.failBase && cursor.baseRecorded) {
                    return Promise.reject(new Error("base history failed"));
                }

                return super.setStorageHistory(room, cursor);
            }
        })();
        const io = createAuthorizedIO({
            platform: () => new TestPlatform({ persistence }),
            treaty,
        });
        const server = io.server({
            getInitialStorage: () => saved,
            onStorageEdits: (event) => {
                batches.push([...event.changes]);
            },
        });
        const roomId = "storage-edits-base-retry";
        const first = manageSessions(server.createRoom(roomId));

        await expect(
            registerAuthorized(first, new TestSocket("session-1"), { io }),
        ).rejects.toThrow("base history failed");
        expect(batches.length).toBeGreaterThan(0);
        expect(
            batches.flat().every((change) => change.kind === "base" && change.seq === 1),
        ).toBe(true);
        await expect(persistence.getStorageHistory(roomId)).resolves.toBeNull();

        persistence.failBase = false;

        const delivered = batches.length;
        const second = manageSessions(server.createRoom(roomId));
        const next = new TestSocket("session-2");

        await registerAuthorized(second, next, { io });

        expect(batches).toHaveLength(delivered + 1);
        expect(batches[delivered]?.[0]?.kind).toBe("base");
        expect(batches[delivered]?.[0]?.seq).toBe(1);

        await initialize(second, next);
        await second.__experimental_storage({ senderId: next.id }).addMessage({ text: "later" });
        await waitForStorageSnapshot();

        const changes = batches.flat();

        expect(changes.at(-1)?.kind).toBe("edit");
        expect(changes.at(-1)?.seq).toBe(2);
        expect(
            changes.slice(0, -1).every((change) => change.kind === "base" && change.seq === 1),
        ).toBe(true);
    });

    it("retries a failed open when the same room registers again", async () => {
        const batches: Edit[][] = [];
        const saved = savedDocument();
        const persistence = new (class extends TestPersistence {
            public failBase = true;

            public override setStorageHistory(
                room: string,
                cursor: StorageHistoryCursor,
            ): Promise<void> {
                if (this.failBase && cursor.baseRecorded) {
                    return Promise.reject(new Error("base history failed"));
                }

                return super.setStorageHistory(room, cursor);
            }
        })();
        const io = createAuthorizedIO({
            platform: () => new TestPlatform({ persistence }),
            treaty,
        });
        const server = io.server({
            getInitialStorage: () => saved,
            onStorageEdits: (event) => {
                batches.push([...event.changes]);
            },
        });
        const roomId = "storage-edits-base-same-room";
        const room = manageSessions(server.createRoom(roomId));

        await expect(
            registerAuthorized(room, new TestSocket("session-1"), { io }),
        ).rejects.toThrow("base history failed");
        expect(batches.length).toBeGreaterThan(0);
        expect(
            batches.flat().every((change) => change.kind === "base" && change.seq === 1),
        ).toBe(true);
        await expect(persistence.getStorageHistory(roomId)).resolves.toBeNull();

        persistence.failBase = false;

        const delivered = batches.length;
        const next = new TestSocket("session-2");

        await registerAuthorized(room, next, { io });

        expect(batches).toHaveLength(delivered + 1);
        expect(batches[delivered]?.[0]?.kind).toBe("base");
        expect(batches[delivered]?.[0]?.seq).toBe(1);

        await initialize(room, next);
        await room.__experimental_storage({ senderId: next.id }).addMessage({ text: "later" });
        await waitForStorageSnapshot();

        const changes = batches.flat();

        expect(changes.at(-1)?.kind).toBe("edit");
        expect(changes.at(-1)?.seq).toBe(2);
        expect(
            changes.slice(0, -1).every((change) => change.kind === "base" && change.seq === 1),
        ).toBe(true);
    });

    it("does not send the base again when its history write lands and then rejects", async () => {
        const batches: Edit[][] = [];
        const saved = savedDocument();
        const persistence = new (class extends TestPersistence {
            public failLandedBase = true;

            public override async setStorageHistory(
                room: string,
                cursor: StorageHistoryCursor,
            ): Promise<void> {
                await super.setStorageHistory(room, cursor);

                if (this.failLandedBase && cursor.baseRecorded && cursor.seq === 1) {
                    throw new Error("base history landed");
                }
            }
        })();
        const io = createAuthorizedIO({
            platform: () => new TestPlatform({ persistence }),
            treaty,
        });
        const server = io.server({
            getInitialStorage: () => saved,
            onStorageEdits: (event) => {
                batches.push([...event.changes]);
            },
        });
        const roomId = "storage-edits-base-landed";
        const room = manageSessions(server.createRoom(roomId));

        try {
            await registerAuthorized(room, new TestSocket("session-1"), { io });
        } catch (error) {
            expect(error).toBeInstanceOf(Error);
            expect((error as Error).message).toBe("base history landed");
        }

        expect(batches.map((batch) => batch.map((change) => change.kind))).toEqual([["base"]]);
        expect(batches[0]?.[0]?.seq).toBe(1);
        await expect(persistence.getStorageHistory(roomId)).resolves.toEqual({
            baseRecorded: true,
            seq: 1,
        });

        persistence.failLandedBase = false;

        const next = new TestSocket("session-2");

        await registerAuthorized(room, next, { io });

        expect(batches).toHaveLength(1);

        await initialize(room, next);
        await room.__experimental_storage({ senderId: next.id }).addMessage({ text: "later" });
        await waitForStorageSnapshot();

        const changes = batches.flat();

        expect(changes.map((change) => change.kind)).toEqual(["base", "edit"]);
        expect(changes.map((change) => change.seq)).toEqual([1, 2]);
    });

    it("retries the opening base when its listener throws", async () => {
        const batches: Edit[][] = [];
        const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
        const saved = savedDocument();
        let fail = true;
        const persistence = new TestPersistence();
        const io = createAuthorizedIO({
            platform: () => new TestPlatform({ persistence }),
            treaty,
        });
        const server = io.server({
            getInitialStorage: () => saved,
            onStorageEdits: (event) => {
                if (fail && event.changes.some((change) => change.kind === "base")) {
                    throw new Error("base listener failed");
                }

                batches.push([...event.changes]);
            },
        });
        const roomId = "storage-edits-base-throw";
        const room = manageSessions(server.createRoom(roomId));

        await expect(
            registerAuthorized(room, new TestSocket("session-1"), { io }),
        ).rejects.toThrow("base listener failed");
        expect(batches).toEqual([]);
        await expect(persistence.getStorageHistory(roomId)).resolves.toBeNull();

        fail = false;

        const next = new TestSocket("session-2");

        await registerAuthorized(room, next, { io });

        expect(batches.map((batch) => batch.map((change) => change.kind))).toEqual([["base"]]);
        expect(batches[0]?.[0]?.seq).toBe(1);

        await initialize(room, next);
        await room.__experimental_storage({ senderId: next.id }).addMessage({ text: "later" });
        await waitForStorageSnapshot();

        const changes = batches.flat();

        expect(changes.map((change) => change.kind)).toEqual(["base", "edit"]);
        expect(changes.map((change) => change.seq)).toEqual([1, 2]);
        errors.mockRestore();
    });

    it("accepts a client seed after a failed open loads nothing the next time", async () => {
        const batches: Edit[][] = [];
        const seed = incremental((doc) => {
            doc.getArray("messages").push(["seed"]);
        });
        let initial: string | null = savedDocument();
        const persistence = new (class extends TestPersistence {
            public failBase = true;

            public override setStorageHistory(
                room: string,
                cursor: StorageHistoryCursor,
            ): Promise<void> {
                if (this.failBase && cursor.baseRecorded) {
                    return Promise.reject(new Error("base history failed"));
                }

                return super.setStorageHistory(room, cursor);
            }
        })();
        const io = createAuthorizedIO({
            platform: () => new TestPlatform({ persistence }),
            treaty,
        });
        const server = io.server({
            getInitialStorage: () => initial,
            onStorageEdits: (event) => {
                batches.push([...event.changes]);
            },
        });
        const roomId = "storage-edits-reseed";
        const room = manageSessions(server.createRoom(roomId));

        await expect(
            registerAuthorized(room, new TestSocket("session-1"), { io }),
        ).rejects.toThrow("base history failed");
        await expect(persistence.getStorageHistory(roomId)).resolves.toBeNull();

        initial = null;
        persistence.failBase = false;

        const next = new TestSocket("session-2");

        await registerAuthorized(room, next, { io });
        await initialize(room, next, seed);
        await waitForStorageSnapshot();

        const edits = batches.flat().filter((change) => change.kind === "edit");

        expect(edits.map((change) => change.seq)).toEqual([1]);
        expect(edits.map((change) => change.procedure)).toEqual([null]);
        expect(messagesFrom(edits.map((change) => change.update))).toEqual(["seed"]);
    });

    it("does not emit a base for an empty load, and a client seed is an edit", async () => {
        const batches: Edit[][] = [];
        const seed = incremental((doc) => {
            doc.getArray("messages").push(["seed"]);
        });
        const io = createAuthorizedIO({ treaty });
        const server = io.server({
            getInitialStorage: () => null,
            onStorageEdits: (event) => {
                batches.push([...event.changes]);
            },
        });
        const room = manageSessions(server.createRoom("storage-edits-empty"));
        const socket = new TestSocket("session-1");

        await registerAuthorized(room, socket, { io });

        expect(batches).toEqual([]);

        await initialize(room, socket, seed);
        await waitForStorageSnapshot();

        const changes = batches.flat();

        expect(changes.map((change) => change.kind)).toEqual(["edit"]);
        expect(changes.map((change) => change.seq)).toEqual([1]);
        expect(changes.map((change) => change.procedure)).toEqual([null]);
        expect(changes.map((change) => change.user)).toEqual([{ id: "session-1" }]);
        expect(messagesFrom(changes.map((change) => change.update))).toEqual(["seed"]);
    });

    it("does not emit a base on wake after an empty room was seeded", async () => {
        const batches: Edit[][] = [];
        const seed = incremental((doc) => {
            doc.getArray("messages").push(["seed"]);
        });
        const persistence = new (class extends TestPersistence {
            public override deleteStorageState(): Promise<void> {
                return Promise.resolve();
            }
        })();
        const io = createAuthorizedIO({
            platform: () => new TestPlatform({ persistence }),
            treaty,
        });
        const server = io.server({
            getInitialStorage: () => null,
            onStorageEdits: (event) => {
                batches.push([...event.changes]);
            },
        });
        const roomId = "storage-edits-empty-wake";
        const first = manageSessions(server.createRoom(roomId));
        const socket = new TestSocket("session-1");

        await registerAuthorized(first, socket, { io });
        await initialize(first, socket, seed);
        await waitForStorageSnapshot();

        expect(batches.flat().map((change) => change.kind)).toEqual(["edit"]);
        expect(batches.flat().map((change) => change.seq)).toEqual([1]);
        await expect(persistence.getStorageHistory(roomId)).resolves.toEqual({
            baseRecorded: false,
            seq: 1,
        });

        await first.evictAll();

        const second = manageSessions(server.createRoom(roomId));
        const next = new TestSocket("session-2");

        await registerAuthorized(second, next, { io });

        expect(batches.flat().map((change) => change.kind)).toEqual(["edit"]);

        await initialize(second, next);
        await second.__experimental_storage({ senderId: next.id }).addMessage({ text: "later" });
        await waitForStorageSnapshot();

        const changes = batches.flat();

        expect(changes.map((change) => change.kind)).toEqual(["edit", "edit"]);
        expect(changes.map((change) => change.seq)).toEqual([1, 2]);
        expect(messagesFrom(changes.map((change) => change.update))).toEqual(["seed", "later"]);
    });

    it("emits a base when the first stored document arrives with no edits yet", async () => {
        const batches: Edit[][] = [];
        let initial: string | null = null;
        const persistence = new TestPersistence();
        const io = createAuthorizedIO({
            platform: () => new TestPlatform({ persistence }),
            treaty,
        });
        const server = io.server({
            getInitialStorage: () => initial,
            onStorageEdits: (event) => {
                batches.push([...event.changes]);
            },
        });
        const roomId = "storage-edits-empty-then-stored";
        const first = manageSessions(server.createRoom(roomId));

        await registerAuthorized(first, new TestSocket("session-1"), { io });

        expect(batches).toEqual([]);
        await expect(persistence.getStorageHistory(roomId)).resolves.toBeNull();

        await first.evictAll();

        initial = savedDocument();

        const second = manageSessions(server.createRoom(roomId));

        await registerAuthorized(second, new TestSocket("session-2"), { io });

        expect(batches.flat().map((change) => change.kind)).toEqual(["base"]);
        expect(batches.flat().map((change) => change.seq)).toEqual([1]);
        expect(messagesFrom([batches[0]?.[0]?.update ?? ""])).toEqual(["saved"]);
    });

    it("stamps an admitted edit with its end clocks", async () => {
        const batches: Edit[][] = [];
        const io = createAuthorizedIO({ treaty });
        const server = io.server({
            getInitialStorage: () => null,
            onStorageEdits: (event) => {
                batches.push([...event.changes]);
            },
        });
        const room = manageSessions(server.createRoom("storage-edits-clocks"));
        const socket = new TestSocket("session-1");

        await registerAuthorized(room, socket, { io });
        await initialize(room, socket);
        await room.__experimental_storage({ senderId: socket.id }).addMessage({ text: "hello" });
        await waitForStorageSnapshot();

        const change = batches.flat()[0];

        expect(change?.kind).toBe("edit");
        expect(change?.seq).toBe(1);
        expect(change?.procedure).toBe("addMessage");
        expect(change?.user).toEqual({ id: "session-1" });
        expect(change?.operator).toBeNull();
        expect(change?.version).toEqual(endClocks(change?.update ?? ""));
    });

    it("does not resend a batch when the listener throws, and the next edit has a higher seq", async () => {
        const batches: Edit[][] = [];
        const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
        let dropped = "";
        let thrown = false;
        const io = createAuthorizedIO({ treaty });
        const server = io.server({
            getInitialStorage: () => null,
            onStorageEdits: (event) => {
                if (!thrown) {
                    thrown = true;
                    dropped = event.changes[0]?.update ?? "";
                    throw new Error("listener failed");
                }

                batches.push([...event.changes]);
            },
        });
        const room = manageSessions(server.createRoom("storage-edits-throw"));
        const socket = new TestSocket("session-1");

        await registerAuthorized(room, socket, { io });
        await initialize(room, socket);
        await room.__experimental_storage({ senderId: socket.id }).addMessage({ text: "first" });
        await waitForStorageSnapshot();
        await room.__experimental_storage({ senderId: socket.id }).addMessage({ text: "second" });
        await waitForStorageSnapshot();

        const changes = batches.flat();

        expect(thrown).toBe(true);
        expect(changes).toHaveLength(1);
        expect(changes[0]?.kind).toBe("edit");
        expect(changes[0]?.seq).toBe(2);
        expect(changes[0]?.procedure).toBe("addMessage");
        expect(messagesFrom([dropped, changes[0]?.update ?? ""])).toEqual(["first", "second"]);
        errors.mockRestore();
    });

    it("retries the same seqs when the history write fails", async () => {
        const batches: Edit[][] = [];
        const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
        const persistence = new (class extends TestPersistence {
            public readonly cursors: StorageHistoryCursor[] = [];
            public failWrites = true;

            public override setStorageHistory(
                room: string,
                cursor: StorageHistoryCursor,
            ): Promise<void> {
                this.cursors.push({ ...cursor });

                const write = super.setStorageHistory(room, cursor);

                if (!this.failWrites) return write;

                return write.then(() => {
                    throw new Error("history write failed");
                });
            }
        })();
        const io = createAuthorizedIO({
            platform: () => new TestPlatform({ persistence }),
            treaty,
        });
        const server = io.server({
            getInitialStorage: () => null,
            onStorageEdits: (event) => {
                batches.push([...event.changes]);
            },
        });
        const room = manageSessions(server.createRoom("storage-edits-history-write"));
        const socket = new TestSocket("session-1");

        await registerAuthorized(room, socket, { io });
        await initialize(room, socket);
        await room.__experimental_storage({ senderId: socket.id }).addMessage({ text: "first" });
        await waitForStorageSnapshot();
        await room.__experimental_storage({ senderId: socket.id }).addMessage({ text: "second" });
        await waitForStorageSnapshot();

        expect(batches).toEqual([]);
        expect(persistence.cursors.length).toBeGreaterThan(0);
        expect(
            persistence.cursors.every(
                (cursor, index) => index === 0 || cursor.seq >= persistence.cursors[index - 1]!.seq,
            ),
        ).toBe(true);

        persistence.failWrites = false;
        await waitForStorageSnapshot();

        const changes = batches.flat();

        expect(changes.map((change) => change.seq)).toEqual([1, 2]);
        expect(changes.map((change) => change.kind)).toEqual(["edit", "edit"]);
        expect(messagesFrom(changes.map((change) => change.update))).toEqual(["first", "second"]);
        expect(
            persistence.cursors.every(
                (cursor, index) => index === 0 || cursor.seq >= persistence.cursors[index - 1]!.seq,
            ),
        ).toBe(true);
        errors.mockRestore();
    });
});
