import { json } from "@pluv/crdt/schema";
import { y } from "@pluv/crdt-yjs/schema";
import { manageSessions } from "@pluv/io";
import { createTreaty } from "@pluv/treaty";
import {
    applyUpdate,
    Doc as YDoc,
    encodeStateAsUpdate,
    encodeStateVector,
    mergeUpdates,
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
    waitUntil,
} from "./__utils__";
import {
    endClocks,
    incremental,
    initialize,
    messagesFrom,
    presence,
    savedDocument,
    send,
    storage,
    type Edit,
} from "./storageEditsRoom";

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
        });
        server.storageEdits.subscribe((event) => {
            batches.push([...event.changes]);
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
        expect(
            batches[0]
                ?.filter((change) => change.kind === "edit")
                .map((change) => change.input?.value),
        ).toEqual([{ text: "hello" }]);
        expect(messagesFrom(batches[0]?.map((change) => change.update) ?? [])).toEqual(["loaded"]);
    });

    it("emits an out-of-order update after the earlier one, lower clock first", async () => {
        const batches: Edit[][] = [];
        const { first, second } = pair();
        const io = createAuthorizedIO({ treaty });
        const server = io.server({
            getInitialStorage: () => null,
        });
        server.storageEdits.subscribe((event) => {
            batches.push([...event.changes]);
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
        });
        server.storageEdits.subscribe((event) => {
            batches.push([...event.changes]);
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
        });
        server.storageEdits.subscribe((event) => {
            batches.push([...event.changes]);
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

    it("keeps an accepted edit when a later save is over the size limit", async () => {
        const batches: Edit[][] = [];
        const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
        const { first, second } = pair();
        const probe = storage.getEmpty();

        probe.applyEncodedState({ update: first });

        const firstBytes = new TextEncoder().encode(probe.getEncodedState()).length;

        probe.applyEncodedState({ update: second });

        const secondBytes = new TextEncoder().encode(probe.getEncodedState()).length;

        probe.destroy();

        expect(secondBytes).toBeGreaterThan(firstBytes);

        const cap = firstBytes + Math.floor((secondBytes - firstBytes) / 2);
        const persistence = new TestPersistence();
        let fail = false;
        const io = createAuthorizedIO({
            limits: { storageMaxSize: cap },
            platform: () => new TestPlatform({ persistence }),
            treaty,
        });
        const server = io.server({
            getInitialStorage: () => null,
        });
        server.storageEdits.subscribe((event) => {
            if (fail) throw new Error("edit failed");

            batches.push([...event.changes]);
        });
        const roomId = "storage-edits-over-size";
        const room = manageSessions(server.createRoom(roomId));
        const socket = new TestSocket("session-1");

        await registerAuthorized(room, socket, { io });
        await initialize(room, socket);
        await send(room, socket, "$updateStorage", { origin: null, update: first });
        await waitForStorageSnapshot();

        expect(messagesFrom([(await persistence.getStorageState(roomId)) ?? ""])).toEqual([
            "first",
        ]);
        await expect(persistence.listStorageEdits(roomId)).resolves.toEqual([]);

        fail = true;
        await send(room, socket, "$updateStorage", { origin: null, update: second });
        await waitForStorageSnapshot();

        await expect(persistence.listStorageEdits(roomId)).resolves.toEqual([
            expect.objectContaining({ accepted: false, seq: 2, update: second }),
        ]);
        expect(messagesFrom([(await persistence.getStorageState(roomId)) ?? ""])).toEqual([
            "first",
        ]);

        fail = false;
        await waitForStorageSnapshot();

        await expect(persistence.listStorageEdits(roomId)).resolves.toEqual([
            expect.objectContaining({ accepted: true, seq: 2, update: second }),
        ]);

        await room.evictAll();

        const restarted = manageSessions(server.createRoom(roomId));

        await registerAuthorized(restarted, new TestSocket("session-2"), { io });

        expect(batches.flat().map((change) => change.seq)).toEqual([1, 2, 2]);
        expect(batches.flat().at(-1)?.update).toBe(second);
        errors.mockRestore();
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
        });
        server.storageEdits.subscribe((event) => {
            batches.push([...event.changes]);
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
        });
        server.storageEdits.subscribe((event) => {
            batches.push([...event.changes]);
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

    it("assigns one seq when the same update is applied twice", async () => {
        const batches: Edit[][] = [];
        const update = incremental((doc) => {
            doc.getArray("messages").push(["once"]);
        });
        const io = createAuthorizedIO({ treaty });
        const server = io.server({
            getInitialStorage: () => null,
        });
        server.storageEdits.subscribe((event) => {
            batches.push([...event.changes]);
        });
        const room = manageSessions(server.createRoom("storage-edits-duplicate"));
        const socket = new TestSocket("session-1");

        await registerAuthorized(room, socket, { io });
        await initialize(room, socket);
        await send(room, socket, "$updateStorage", { origin: null, update });
        await send(room, socket, "$updateStorage", { origin: null, update });
        await waitForStorageSnapshot();

        const changes = batches.flat();

        expect(changes.map((change) => change.kind)).toEqual(["edit"]);
        expect(changes.map((change) => change.seq)).toEqual([1]);
        expect(changes.map((change) => change.update)).toEqual([update]);
        expect(changes.map((change) => change.user)).toEqual([{ id: "session-1" }]);
        expect(messagesFrom(changes.map((change) => change.update))).toEqual(["once"]);
    });

    it("does not assign another seq when a saved update is sent again", async () => {
        const batches: Edit[][] = [];
        const { first, second } = pair();
        const persistence = new TestPersistence();
        const io = createAuthorizedIO({
            platform: () => new TestPlatform({ persistence }),
            treaty,
        });
        const server = io.server({
            getInitialStorage: () => null,
        });
        server.storageEdits.subscribe((event) => {
            batches.push([...event.changes]);
        });
        const roomId = "storage-edits-contained-retry";
        const room = manageSessions(server.createRoom(roomId));
        const socket = new TestSocket("session-1");

        await registerAuthorized(room, socket, { io });
        await initialize(room, socket);
        await send(room, socket, "$updateStorage", { origin: null, update: first });
        await waitForStorageSnapshot();
        await expect(persistence.listStorageEdits(roomId)).resolves.toEqual([]);

        await send(room, socket, "$updateStorage", { origin: null, update: first });
        await send(room, socket, "$updateStorage", { origin: null, update: second });
        await waitForStorageSnapshot();

        const changes = batches.flat();

        expect(changes.map((change) => change.update)).toEqual([first, second]);
        expect(changes.map((change) => change.seq)).toEqual([1, 2]);
        expect(messagesFrom(changes.map((change) => change.update))).toEqual(["first", "second"]);
    });

    it("does not attribute a write that happens after await", async () => {
        const batches: Edit[][] = [];
        const gate = deferred<void>();
        const io = createAuthorizedIO({ treaty });
        const server = io.server({
            getInitialStorage: () => null,
            router: io.router({
                write: io.procedure.broadcast(async (_input, { doc }) => {
                    await gate.promise;
                    doc.get("messages").push(["later"]);

                    return {};
                }),
            }),
        });
        server.storageEdits.subscribe((event) => {
            batches.push([...event.changes]);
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
        });
        server.storageEdits.subscribe((event) => {
            batches.push([...event.changes]);
        });
        const room = manageSessions(server.createRoom("storage-edits-destroy"));
        const socket = new TestSocket("session-1");

        await registerAuthorized(room, socket, { io });
        await initialize(room, socket, update);

        expect(batches.flat().map((change) => change.procedure)).toEqual([null]);

        await room.__experimental_storage({ senderId: socket.id }).addMessage({ text: "hello" });

        expect(batches).toHaveLength(1);

        const started = Date.now();

        await room.evictAll();

        expect(Date.now() - started).toBeLessThan(900);
        expect(batches.flat().map((change) => change.procedure)).toEqual([null, "addMessage"]);
        expect(batches.flat().map((change) => change.user)).toEqual([
            { id: "session-1" },
            { id: "session-1" },
        ]);
        expect(messagesFrom(batches.flat().map((change) => change.update))).toEqual([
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
        });
        server.storageEdits.subscribe((event) => {
            batches.push([...event.changes]);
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
        });
        server.storageEdits.subscribe((event) => {
            batches.push([...event.changes]);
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
        });
        server.storageEdits.subscribe((event) => {
            batches.push([...event.changes]);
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
        });
        server.storageEdits.subscribe((event) => {
            batches.push([...event.changes]);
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

    it("does not emit a base for an empty load, and a client seed is an edit", async () => {
        const batches: Edit[][] = [];
        const seed = incremental((doc) => {
            doc.getArray("messages").push(["seed"]);
        });
        const io = createAuthorizedIO({ treaty });
        const server = io.server({
            getInitialStorage: () => null,
        });
        server.storageEdits.subscribe((event) => {
            batches.push([...event.changes]);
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
        });
        server.storageEdits.subscribe((event) => {
            batches.push([...event.changes]);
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
        });
        server.storageEdits.subscribe((event) => {
            batches.push([...event.changes]);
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
        });
        server.storageEdits.subscribe((event) => {
            batches.push([...event.changes]);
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
        expect(change?.input).toEqual({
            omittedKeys: [],
            isTooLarge: false,
            isTruncated: false,
            value: { text: "hello" },
        });
        expect(change?.version).toEqual(endClocks(change?.update ?? ""));
    });

    it("records server-run procedure args and leaves client-local args empty", async () => {
        const batches: Edit[][] = [];
        const io = createAuthorizedIO({ treaty });
        const server = io.server({
            getInitialStorage: () => null,
        });
        server.storageEdits.subscribe((event) => {
            batches.push([...event.changes]);
        });
        const room = manageSessions(server.createRoom("storage-edits-input"));
        const socket = new TestSocket("session-1");
        const update = incremental((doc) => {
            doc.getArray("messages").push(["client"]);
        });

        await registerAuthorized(room, socket, { io });
        await initialize(room, socket);
        await send(room, socket, "$updateStorage", {
            origin: null,
            procedure: "addMessage",
            update,
        });
        await room.__experimental_storage({ senderId: socket.id }).addMessage({ text: "server" });
        await waitForStorageSnapshot();

        const edits = batches.flat().filter((change) => change.kind === "edit");

        expect(edits.map((change) => change.procedure)).toEqual(["addMessage", "addMessage"]);
        expect(edits.every((change) => change.input)).toBe(true);
        expect(edits.map((change) => change.input?.value)).toEqual([null, { text: "server" }]);
        expect(edits.map((change) => change.input?.isTooLarge)).toEqual([false, false]);
    });

    it("records procedure args from a client $invokeStorageProcedure call", async () => {
        const batches: Edit[][] = [];
        const io = createAuthorizedIO({ treaty });
        const server = io.server({
            getInitialStorage: () => null,
        });
        server.storageEdits.subscribe((event) => {
            batches.push([...event.changes]);
        });
        const room = manageSessions(server.createRoom("storage-edits-input-invoke"));
        const socket = new TestSocket("session-1");

        await registerAuthorized(room, socket, { io });
        await initialize(room, socket);
        await send(room, socket, "$invokeStorageProcedure", {
            name: "addMessage",
            data: { text: "invoked" },
            requestId: "storage-input-invoke",
        });
        await waitForStorageSnapshot();

        const edit = batches.flat().find((change) => change.procedure === "addMessage");

        expect(edit?.input?.value).toEqual({ text: "invoked" });
        expect(edit?.input?.isTooLarge).toBe(false);
    });

    it("redelivers stored procedure args after a wake", async () => {
        const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
        const batches: Edit[][] = [];
        const persistence = new TestPersistence();
        const io = createAuthorizedIO({
            platform: () => new TestPlatform({ persistence }),
            treaty,
        });
        let fail = true;
        const server = io.server({
            getInitialStorage: () => null,
        });
        server.storageEdits.subscribe((event) => {
            if (
                fail &&
                event.changes.some(
                    (change) => change.kind === "edit" && change.procedure === "addMessage",
                )
            ) {
                throw new Error("listener failed");
            }

            batches.push([...event.changes]);
        });
        const roomId = "storage-edits-input-wake";
        const room = manageSessions(server.createRoom(roomId));
        const socket = new TestSocket("session-1");

        await registerAuthorized(room, socket, { io });
        await initialize(room, socket);
        await room.__experimental_storage({ senderId: socket.id }).addMessage({ text: "hello" });
        await waitForStorageSnapshot();

        fail = false;
        await room.evictAll();

        const restarted = manageSessions(server.createRoom(roomId));

        await registerAuthorized(restarted, new TestSocket("session-2"), { io });
        await waitForStorageSnapshot();

        const edit = batches
            .flat()
            .find((change) => change.kind === "edit" && change.procedure === "addMessage");

        expect(edit?.input?.value).toEqual({ text: "hello" });
        expect(edit?.input?.isTruncated).toBe(false);
        errors.mockRestore();
    });

    it("records a too-large procedure preview without dropping the edit", async () => {
        const batches: Edit[][] = [];
        const local = createTreaty({ user: testAuthorizeUser, presence, storage });
        const addBlob = local.procedure.storage
            .input(z.object({ blob: z.record(z.string(), z.string()) }))
            .resolve((_input, { storage: docStorage }) => {
                docStorage.messages.push(["blob"]);
            });
        const blobTreaty = local.router({ addBlob });
        const io = createAuthorizedIO({ treaty: blobTreaty });
        const server = io.server({
            getInitialStorage: () => null,
        });
        server.storageEdits.subscribe((event) => {
            batches.push([...event.changes]);
        });
        const room = manageSessions(server.createRoom("storage-edits-input-large"));
        const socket = new TestSocket("session-1");
        const blob = Object.fromEntries(
            Array.from({ length: 20 }, (_, index) => [`k${index}`, "x".repeat(128)]),
        );

        await registerAuthorized(room, socket, { io });
        await initialize(room, socket);
        await room.__experimental_storage({ senderId: socket.id }).addBlob({ blob });
        await waitForStorageSnapshot();

        const edit = batches.flat().find((change) => change.procedure === "addBlob");

        expect(edit?.input?.value).toBeNull();
        expect(edit?.input?.isTooLarge).toBe(true);
        expect(messagesFrom(edit?.update ? [edit.update] : [])).toEqual(["blob"]);
    });

    it("records the edit when the procedure input preview cannot be built", async () => {
        const batches: Edit[][] = [];
        const local = createTreaty({ user: testAuthorizeUser, presence, storage });
        const addCircular = local.procedure.storage
            .input({
                "~standard": {
                    validate: () => {
                        const value: { self?: unknown } = {};

                        value.self = value;

                        return { value };
                    },
                    vendor: "pluv-test",
                    version: 1,
                },
            })
            .resolve((_input, { storage: docStorage }) => {
                docStorage.messages.push(["circular"]);
            });
        const circularTreaty = local.router({ addCircular });
        const io = createAuthorizedIO({ treaty: circularTreaty });
        const server = io.server({
            getInitialStorage: () => null,
        });
        server.storageEdits.subscribe((event) => {
            batches.push([...event.changes]);
        });
        const room = manageSessions(server.createRoom("storage-edits-input-fail"));
        const socket = new TestSocket("session-1");

        await registerAuthorized(room, socket, { io });
        await initialize(room, socket);
        await room.__experimental_storage({ senderId: socket.id }).addCircular({});
        await waitForStorageSnapshot();

        const edit = batches.flat().find((change) => change.procedure === "addCircular");

        expect(edit?.kind).toBe("edit");
        expect(edit?.input?.value).toBeNull();
        expect(edit?.input?.isTooLarge).toBe(false);
        expect(messagesFrom(edit?.update ? [edit.update] : [])).toEqual(["circular"]);
    });

    it("writes no edit rows without a listener and clears rows left behind", async () => {
        const persistence = new TestPersistence();
        const roomId = "storage-edits-no-listener";

        await persistence.appendStorageEdits(roomId, { baseRecorded: false, seq: 1 }, [
            {
                accepted: false,
                down: "",
                input: { isTooLarge: false, isTruncated: false, omittedKeys: [], value: null },
                kind: "edit",
                operator: null,
                procedure: null,
                seq: 1,
                stateVector: null,
                update: "left-behind",
                user: null,
                version: [],
            },
        ]);

        const io = createAuthorizedIO({
            platform: () => new TestPlatform({ persistence }),
            treaty,
        });
        const server = io.server({
            getInitialStorage: () => null,
        });
        const room = manageSessions(server.createRoom(roomId));

        await tick();
        await expect(persistence.listStorageEdits(roomId)).resolves.toEqual([]);
        await expect(persistence.getStorageHistory(roomId)).resolves.toEqual({
            baseRecorded: false,
            seq: 1,
        });

        const socket = new TestSocket("session-1");

        await registerAuthorized(room, socket, { io });
        await initialize(room, socket);
        await room.__experimental_storage({ senderId: socket.id }).addMessage({ text: "later" });
        await waitForStorageSnapshot();
        await expect(persistence.listStorageEdits(roomId)).resolves.toEqual([]);
    });

    it("keeps an edit until the listener returns, then drops it once the snapshot is stored", async () => {
        const batches: Edit[][] = [];
        const gate = deferred<void>();
        const persistence = new TestPersistence();
        const io = createAuthorizedIO({
            platform: () => new TestPlatform({ persistence }),
            treaty,
        });
        const server = io.server({
            getInitialStorage: () => null,
        });
        server.storageEdits.subscribe(async (event) => {
            batches.push([...event.changes]);
            await gate.promise;
        });
        const roomId = "storage-edits-hold-listener";
        const room = manageSessions(server.createRoom(roomId));
        const socket = new TestSocket("session-1");

        await registerAuthorized(room, socket, { io });
        await initialize(room, socket);
        await room.__experimental_storage({ senderId: socket.id }).addMessage({ text: "first" });
        await waitUntil(() => batches.flat().length > 0);

        const waiting = await persistence.listStorageEdits(roomId);

        expect(waiting.map((row) => ({ accepted: row.accepted, seq: row.seq }))).toEqual([
            { accepted: false, seq: 1 },
        ]);
        await expect(persistence.getStorageState(roomId)).resolves.toBeNull();
        await expect(persistence.getStorageHistory(roomId)).resolves.toEqual({
            baseRecorded: false,
            seq: 1,
        });

        gate.resolve();
        await waitForStorageSnapshot();

        expect(batches.flat().map((change) => change.seq)).toEqual([1]);
        await expect(persistence.listStorageEdits(roomId)).resolves.toEqual([]);
        await expect(persistence.getStorageState(roomId)).resolves.toEqual(expect.any(String));
        await expect(persistence.getStorageHistory(roomId)).resolves.toEqual({
            baseRecorded: false,
            seq: 1,
        });
    });

    it("drops an accepted base once the listener returns and keeps the history cursor", async () => {
        const batches: Edit[][] = [];
        const saved = savedDocument();
        const persistence = new TestPersistence();
        const io = createAuthorizedIO({
            platform: () => new TestPlatform({ persistence }),
            treaty,
        });
        const server = io.server({
            getInitialStorage: () => saved,
        });
        server.storageEdits.subscribe((event) => {
            batches.push([...event.changes]);
        });
        const roomId = "storage-edits-drop-base";
        const first = manageSessions(server.createRoom(roomId));

        await registerAuthorized(first, new TestSocket("session-1"), { io });

        expect(batches.flat().map((change) => ({ kind: change.kind, seq: change.seq }))).toEqual([
            { kind: "base", seq: 1 },
        ]);
        await expect(persistence.listStorageEdits(roomId)).resolves.toEqual([]);
        await expect(persistence.getStorageState(roomId)).resolves.toBeNull();
        await expect(persistence.getStorageHistory(roomId)).resolves.toEqual({
            baseRecorded: true,
            seq: 1,
        });

        await first.evictAll();

        const second = manageSessions(server.createRoom(roomId));
        const next = new TestSocket("session-2");

        await registerAuthorized(second, next, { io });

        expect(batches.flat().map((change) => change.seq)).toEqual([1]);

        await initialize(second, next);
        await second.__experimental_storage({ senderId: next.id }).addMessage({ text: "later" });
        await waitForStorageSnapshot();

        expect(batches.flat().map((change) => ({ kind: change.kind, seq: change.seq }))).toEqual([
            { kind: "base", seq: 1 },
            { kind: "edit", seq: 2 },
        ]);
        await expect(persistence.listStorageEdits(roomId)).resolves.toEqual([]);
        await expect(persistence.getStorageHistory(roomId)).resolves.toEqual({
            baseRecorded: true,
            seq: 2,
        });
    });

    it("does not assign another seq when an update already in the outbox is sent again", async () => {
        const batches: Edit[][] = [];
        const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
        const persistence = new (class extends TestPersistence {
            public override setStorageState(): Promise<void> {
                return Promise.reject(new Error("snapshot blocked"));
            }
        })();
        const io = createAuthorizedIO({
            platform: () => new TestPlatform({ persistence }),
            treaty,
        });
        const server = io.server({
            getInitialStorage: () => null,
        });
        server.storageEdits.subscribe((event) => {
            batches.push([...event.changes]);
        });
        const roomId = "storage-edits-seen-update";
        const room = manageSessions(server.createRoom(roomId));
        const socket = new TestSocket("session-1");

        await registerAuthorized(room, socket, { io });
        await initialize(room, socket);
        await room.__experimental_storage({ senderId: socket.id }).addMessage({ text: "first" });
        await waitForStorageSnapshot();

        const update = batches.flat()[0]?.update ?? "";

        expect(batches.flat().map((change) => change.seq)).toEqual([1]);
        expect(
            (await persistence.listStorageEdits(roomId)).map((row) => ({
                accepted: row.accepted,
                seq: row.seq,
                update: row.update,
            })),
        ).toEqual([{ accepted: true, seq: 1, update }]);

        await send(room, socket, "$updateStorage", { origin: null, update });
        await waitForStorageSnapshot();

        expect(batches.flat().map((change) => change.seq)).toEqual([1]);
        expect((await persistence.listStorageEdits(roomId)).map((row) => row.seq)).toEqual([1]);

        await room.__experimental_storage({ senderId: socket.id }).addMessage({ text: "second" });
        await waitForStorageSnapshot();

        expect(batches.flat().map((change) => change.seq)).toEqual([1, 2]);
        expect(messagesFrom(batches.flat().map((change) => change.update))).toEqual([
            "first",
            "second",
        ]);
        expect(
            (await persistence.listStorageEdits(roomId)).map((row) => ({
                accepted: row.accepted,
                seq: row.seq,
            })),
        ).toEqual([
            { accepted: true, seq: 1 },
            { accepted: true, seq: 2 },
        ]);
        errors.mockRestore();
    });

    it("omits down unless the subscriber asks for it", async () => {
        const batches: Edit[][] = [];
        const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
        const persistence = new TestPersistence();
        const io = createAuthorizedIO({
            platform: () => new TestPlatform({ persistence }),
            treaty,
        });
        const server = io.server({
            getInitialStorage: () => null,
        });
        server.storageEdits.subscribe((event) => {
            batches.push([...event.changes]);
            throw new Error("keep the stored row");
        });
        const roomId = "storage-edits-no-down";
        const room = manageSessions(server.createRoom(roomId));
        const socket = new TestSocket("session-1");

        await registerAuthorized(room, socket, { io });
        await initialize(room, socket);
        await room.__experimental_storage({ senderId: socket.id }).addMessage({ text: "hello" });
        await waitForStorageSnapshot();

        const edit = batches.flat().find((change) => change.kind === "edit");
        const stored = (await persistence.listStorageEdits(roomId)).find(
            (row) => row.kind === "edit",
        );

        expect(edit?.update).toEqual(expect.any(String));
        expect(edit).not.toHaveProperty("down");
        expect(stored?.down).toBeNull();
        errors.mockRestore();
    });

    it("redelivers a stored down when the subscriber omits down", async () => {
        const batches: Edit[][] = [];
        const persistence = new TestPersistence();
        const update = incremental((doc) => {
            doc.getArray("messages").push(["kept"]);
        });
        const roomId = "storage-edits-stored-down";
        const io = createAuthorizedIO({
            platform: () => new TestPlatform({ persistence }),
            treaty,
        });

        await persistence.appendStorageEdits(roomId, { baseRecorded: true, seq: 2 }, [
            {
                accepted: false,
                down: "back",
                input: { isTooLarge: false, isTruncated: false, omittedKeys: [], value: null },
                kind: "edit",
                operator: null,
                procedure: "addMessage",
                seq: 2,
                stateVector: null,
                update,
                user: null,
                version: endClocks(update),
            },
        ]);
        await persistence.setStorageState(roomId, savedDocument());

        const server = io.server({
            getInitialStorage: () => savedDocument(),
        });
        server.storageEdits.subscribe((event) => {
            batches.push([...event.changes]);
        });
        const room = manageSessions(server.createRoom(roomId));

        await registerAuthorized(room, new TestSocket("session-1"), { io });

        expect(batches.flat().find((change) => change.kind === "edit")?.down).toBe("back");
    });

    it("puts a compensating down on every edit and restores one write", async () => {
        const batches: Edit[][] = [];
        const io = createAuthorizedIO({ treaty });
        const server = io.server({
            getInitialStorage: () => null,
        });
        server.storageEdits.subscribe(
            (event) => {
                batches.push([...event.changes]);
            },
            { down: true },
        );
        const room = manageSessions(server.createRoom("storage-edits-down"));
        const socket = new TestSocket("session-1");

        await registerAuthorized(room, socket, { io });
        await initialize(room, socket);
        await room.__experimental_storage({ senderId: socket.id }).addMessage({ text: "hello" });
        await waitForStorageSnapshot();

        const edit = batches.flat().find((change) => change.kind === "edit");
        const doc = new YDoc();

        expect(edit?.down).toEqual(expect.any(String));
        expect(edit?.down?.length).toBeGreaterThan(0);

        applyUpdate(doc, Buffer.from(edit?.update ?? "", "base64"));
        applyUpdate(doc, Buffer.from(edit?.down ?? "", "base64"));

        expect(doc.getArray("messages").toJSON()).toEqual([]);
        doc.destroy();
    });

    it("restores a deleted message from down", async () => {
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
        });
        server.storageEdits.subscribe(
            (event) => {
                batches.push([...event.changes]);
            },
            { down: true },
        );
        const room = manageSessions(server.createRoom("storage-edits-down-delete"));
        const socket = new TestSocket("session-1");

        await registerAuthorized(room, socket, { io });
        await initialize(room, socket, seed);
        await room.__experimental_storage({ senderId: socket.id }).deleteMessage({});
        await waitForStorageSnapshot();

        const edit = batches.flat().find((change) => change.procedure === "deleteMessage");
        const doc = new YDoc();

        applyUpdate(doc, Buffer.from(seed, "base64"));
        applyUpdate(doc, Buffer.from(edit?.update ?? "", "base64"));
        applyUpdate(doc, Buffer.from(edit?.down ?? "", "base64"));

        expect(doc.getArray("messages").toJSON()).toEqual(["gone"]);
        doc.destroy();
    });

    it("restores a deleted map key from down", async () => {
        const batches: Edit[][] = [];
        const mapStorage = y.schema({
            meta: y.yMap(json.string()),
        });
        const local = createTreaty({ user: testAuthorizeUser, presence, storage: mapStorage });
        const putTitle = local.procedure.storage
            .input(z.object({ title: z.string() }))
            .resolve(({ title }, { storage: docStorage }) => {
                docStorage.meta.set("title", title);
            });
        const deleteTitle = local.procedure.storage
            .input(z.object({}))
            .resolve((_input, { storage: docStorage }) => {
                docStorage.meta.delete("title");
            });
        const io = createAuthorizedIO({ treaty: local.router({ deleteTitle, putTitle }) });
        const server = io.server({
            getInitialStorage: () => null,
        });
        server.storageEdits.subscribe(
            (event) => {
                batches.push([...event.changes]);
            },
            { down: true },
        );
        const room = manageSessions(server.createRoom("storage-edits-down-map"));
        const socket = new TestSocket("session-1");

        await registerAuthorized(room, socket, { io });
        await initialize(room, socket);
        await room.__experimental_storage({ senderId: socket.id }).putTitle({ title: "hello" });
        await room.__experimental_storage({ senderId: socket.id }).deleteTitle({});
        await waitForStorageSnapshot();

        const edit = batches.flat().find((change) => change.procedure === "deleteTitle");
        const seeded = batches.flat().find((change) => change.procedure === "putTitle");
        const doc = new YDoc();

        applyUpdate(doc, Buffer.from(seeded?.update ?? "", "base64"));
        applyUpdate(doc, Buffer.from(edit?.update ?? "", "base64"));
        applyUpdate(doc, Buffer.from(edit?.down ?? "", "base64"));

        expect(doc.getMap("meta").toJSON()).toEqual({ title: "hello" });
        doc.destroy();
    });

    it("repeats the same down when a seq is sent again", async () => {
        const batches: Edit[][] = [];
        const persistence = new TestPersistence();
        let fail = true;
        const io = createAuthorizedIO({
            platform: () => new TestPlatform({ persistence }),
            treaty,
        });
        const server = io.server({
            getInitialStorage: () => null,
        });
        server.storageEdits.subscribe(
            (event) => {
                if (fail && event.changes.some((change) => change.kind === "edit")) {
                    throw new Error("edit listener failed");
                }

                batches.push([...event.changes]);
            },
            { down: true },
        );
        const roomId = "storage-edits-down-replay";
        const room = manageSessions(server.createRoom(roomId));
        const socket = new TestSocket("session-1");

        await registerAuthorized(room, socket, { io });
        await initialize(room, socket);
        await room.__experimental_storage({ senderId: socket.id }).addMessage({ text: "first" });
        await waitForStorageSnapshot();

        const stored = (await persistence.listStorageEdits(roomId)).find(
            (row) => row.kind === "edit",
        );

        await room.evictAll();

        fail = false;

        const restarted = manageSessions(server.createRoom(roomId));

        await registerAuthorized(restarted, new TestSocket("session-2"), { io });

        expect(stored?.down?.length).toBeGreaterThan(0);
        expect(batches.flat().find((change) => change.kind === "edit")?.down).toBe(stored?.down);
    });

    it("emits a covered gap with a non-empty down", async () => {
        const batches: Edit[][] = [];
        const { earlier, rest } = partial();
        const io = createAuthorizedIO({ treaty });
        const server = io.server({
            getInitialStorage: () => null,
        });
        server.storageEdits.subscribe(
            (event) => {
                batches.push([...event.changes]);
            },
            { down: true },
        );
        const room = manageSessions(server.createRoom("storage-edits-down-gap"));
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

        const edits = batches.flat().filter((change) => change.kind === "edit");
        const covered = edits.find((change) => change.update === rest);
        const doc = new YDoc();

        expect(edits.map((change) => change.update).toSorted()).toEqual([earlier, rest].toSorted());
        expect(edits.every((change) => (change.down?.length ?? 0) > 0)).toBe(true);

        applyUpdate(doc, Buffer.from(earlier, "base64"));
        applyUpdate(doc, Buffer.from(rest, "base64"));
        applyUpdate(doc, Buffer.from(covered?.down ?? "", "base64"));

        expect(doc.getArray("messages").toJSON()).toEqual(["first"]);
        doc.destroy();
    });

    it("emits a queued reservation later with down", async () => {
        const batches: Edit[][] = [];
        const { first, second } = pair();
        const io = createAuthorizedIO({ treaty });
        const server = io.server({
            getInitialStorage: () => null,
        });
        server.storageEdits.subscribe(
            (event) => {
                batches.push([...event.changes]);
            },
            { down: true },
        );
        const room = manageSessions(server.createRoom("storage-edits-down-queued"));
        const socket = new TestSocket("session-1");

        await registerAuthorized(room, socket, { io });
        await initialize(room, socket);
        await send(room, socket, "$updateStorage", { origin: null, update: second });
        await waitForStorageSnapshot();

        expect(batches.flat()).toEqual([]);

        await send(room, socket, "$updateStorage", {
            origin: null,
            procedure: "addMessage",
            update: first,
        });
        await waitForStorageSnapshot();

        const edits = batches.flat().filter((change) => change.kind === "edit");

        expect(edits.map((change) => change.update)).toEqual([first, second]);
        expect(edits.every((change) => (change.down?.length ?? 0) > 0)).toBe(true);
    });

    it("lets the next admitted edit invert after a dropped update lands", async () => {
        const batches: Edit[][] = [];
        const { first, second, third } = pendingChain();
        const cap = Math.max(first.length, second.length, third.length);
        const io = createAuthorizedIO({
            limits: { storageMaxSize: cap },
            treaty,
        });
        const server = io.server({
            getInitialStorage: () => null,
        });
        server.storageEdits.subscribe(
            (event) => {
                batches.push([...event.changes]);
            },
            { down: true },
        );
        const room = manageSessions(server.createRoom("storage-edits-down-dropped"));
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

        const edit = batches.flat().find((change) => change.update === third);
        const doc = new YDoc();

        applyUpdate(doc, Buffer.from(first, "base64"));
        applyUpdate(doc, Buffer.from(second, "base64"));
        applyUpdate(doc, Buffer.from(third, "base64"));
        applyUpdate(doc, Buffer.from(edit?.down ?? "", "base64"));

        expect(doc.getArray("messages").toJSON()).toEqual(["one", "two"]);
        doc.destroy();
    });

    it("lets the next admitted edit invert after an oversized update lands", async () => {
        const batches: Edit[][] = [];
        const large = incremental((doc) => {
            doc.getArray("messages").push(["a", "b", "c", "d", "e", "f", "g", "h"]);
        });
        const small = incremental((doc) => {
            doc.getArray("messages").push(["later"]);
        });
        const io = createAuthorizedIO({
            limits: { storageMaxSize: small.length },
            treaty,
        });
        const server = io.server({
            getInitialStorage: () => null,
        });
        server.storageEdits.subscribe(
            (event) => {
                batches.push([...event.changes]);
            },
            { down: true },
        );
        const room = manageSessions(server.createRoom("storage-edits-down-oversize"));
        const socket = new TestSocket("session-1");

        expect(large.length).toBeGreaterThan(small.length);

        await registerAuthorized(room, socket, { io });
        await initialize(room, socket);
        await send(room, socket, "$updateStorage", { origin: null, update: large });
        await send(room, socket, "$updateStorage", { origin: null, update: small });
        await waitForStorageSnapshot();

        const edits = batches.flat().filter((change) => change.kind === "edit");
        const edit = edits.find((change) => change.update === small);
        const doc = new YDoc();

        expect(edits.map((change) => change.update)).toEqual([small]);

        applyUpdate(doc, Buffer.from(large, "base64"));
        applyUpdate(doc, Buffer.from(small, "base64"));
        applyUpdate(doc, Buffer.from(edit?.down ?? "", "base64"));

        expect(doc.getArray("messages").toJSON()).toEqual(["a", "b", "c", "d", "e", "f", "g", "h"]);
        doc.destroy();
    });

    it("keeps a left-out fragment in the document with no edit record", async () => {
        const batches: Edit[][] = [];
        const { rest } = partial();
        const persistence = new TestPersistence();
        const io = createAuthorizedIO({
            platform: () => new TestPlatform({ persistence }),
            treaty,
        });
        const server = io.server({
            getInitialStorage: () => null,
        });
        server.storageEdits.subscribe((event) => {
            batches.push([...event.changes]);
        });
        const roomId = "storage-edits-down-fragment";
        const room = manageSessions(server.createRoom(roomId));
        const socket = new TestSocket("session-1");

        await registerAuthorized(room, socket, { io });
        await initialize(room, socket);
        await send(room, socket, "$updateStorage", {
            origin: null,
            procedure: "addMessage",
            update: rest,
        });
        await room.evictAll();

        expect(batches.flat()).toEqual([]);
        expect(messagesFrom([(await persistence.getStorageState(roomId)) ?? ""])).toEqual(["peer"]);
        await expect(persistence.listStorageEdits(roomId)).resolves.toEqual([]);
    });
});
