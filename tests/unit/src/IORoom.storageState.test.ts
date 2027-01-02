import { manageSessions } from "@pluv/io";
import { RoomFacet } from "@pluv/platform";
import { createTreaty } from "@pluv/treaty";
import { applyUpdate, Doc as YDoc } from "yjs";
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
    waitForStorageSnapshot,
    waitUntil,
} from "./__utils__";
import { initialize, messagesFrom, savedDocument, storage, type Edit } from "./storageEditsRoom";

const presence = z.object({
    selectionId: z.string().nullable(),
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

const applyStorageState = (encodedState: string, updates: readonly string[]): string[] => {
    const doc = new YDoc();

    applyUpdate(doc, Buffer.from(encodedState, "base64"));

    for (const update of updates) {
        applyUpdate(doc, Buffer.from(update, "base64"));
    }

    const messages = doc.getArray("messages").toJSON() as string[];

    doc.destroy();

    return messages;
};

describe("IORoom storage state", () => {
    it("returns encoded state, state vector, and the covered seq after admitted edits", async () => {
        const batches: Edit[][] = [];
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
        const roomId = "storage-state-admitted";
        const ioRoom = server.createRoom(roomId);
        const room = manageSessions(ioRoom);
        const socket = new TestSocket("session-1");

        await registerAuthorized(room, socket, { io });
        await initialize(room, socket);
        await room.__experimental_storage({ senderId: socket.id }).addMessage({ text: "one" });

        const state = await room.readStorageState();
        const edits = batches.flat();

        expect(state).not.toBeNull();
        expect(state?.seq).toBe(edits.at(-1)?.seq);
        expect(messagesFrom([state?.encodedState ?? ""])).toEqual(["one"]);
        expect(state?.stateVector.length).toBeGreaterThan(0);

        const loaded = storage.getEmpty();

        loaded.applyEncodedState({ update: state?.encodedState ?? "" });

        expect(loaded.getEncodedState()).toBe(state?.encodedState);
        expect(loaded.getStateVector()).toBe(state?.stateVector);
        loaded.destroy();
    });

    it("reaches the later document by applying edits after the returned seq", async () => {
        const batches: Edit[][] = [];
        const io = createAuthorizedIO({ treaty });
        const server = io.server({
            getInitialStorage: () => null,
        });
        server.storageEdits.subscribe((event) => {
            batches.push([...event.changes]);
        });
        const ioRoom = server.createRoom("storage-state-replay");
        const room = manageSessions(ioRoom);
        const socket = new TestSocket("session-1");

        await registerAuthorized(room, socket, { io });
        await initialize(room, socket);
        await room.__experimental_storage({ senderId: socket.id }).addMessage({ text: "one" });

        const state = await room.readStorageState();

        await room.__experimental_storage({ senderId: socket.id }).addMessage({ text: "two" });
        await room.readStorageState();
        await waitUntil(() => batches.flat().some((change) => change.seq > (state?.seq ?? 0)));

        const later = batches
            .flat()
            .filter((change) => change.seq > (state?.seq ?? 0))
            .map((change) => change.update);

        expect(state).not.toBeNull();
        expect(applyStorageState(state?.encodedState ?? "", later)).toEqual(["one", "two"]);
    });

    it("withholds storage state while a draft has no seq", async () => {
        const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
        const persistence = new (class extends TestPersistence {
            public failWrites = true;

            public override setStorageHistory(
                room: string,
                cursor: { seq: number; baseRecorded: boolean },
            ): Promise<void> {
                if (this.failWrites) return Promise.reject(new Error("history write failed"));

                return super.setStorageHistory(room, cursor);
            }
        })();
        const io = createAuthorizedIO({
            platform: () => new TestPlatform({ persistence }),
            treaty,
        });
        const server = io.server({
            getInitialStorage: () => null,
        });
        server.storageEdits.subscribe(() => undefined);
        const ioRoom = server.createRoom("storage-state-unstamped");
        const room = manageSessions(ioRoom);
        const socket = new TestSocket("session-1");

        await registerAuthorized(room, socket, { io });
        await initialize(room, socket);
        await room.__experimental_storage({ senderId: socket.id }).addMessage({ text: "kept" });

        await expect(room.readStorageState()).resolves.toBeNull();
        errors.mockRestore();
    });

    it("returns empty for an empty room", async () => {
        const io = createAuthorizedIO({ treaty });
        const server = io.server({
            getInitialStorage: () => null,
        });
        server.storageEdits.subscribe(() => undefined);
        const ioRoom = server.createRoom("storage-state-empty");
        const room = manageSessions(ioRoom);

        await ioRoom["~"].whenReady();

        await expect(room.readStorageState()).resolves.toBeNull();
    });

    it("returns empty for an empty room with no edit log", async () => {
        const io = createAuthorizedIO({ treaty });
        const server = io.server({
            getInitialStorage: () => null,
        });
        const ioRoom = server.createRoom("storage-state-empty-no-listener");
        const room = manageSessions(ioRoom);

        await ioRoom["~"].whenReady();

        await expect(room.readStorageState()).resolves.toBeNull();
    });

    it("does not write customer storage or call onStorageSnapshot", async () => {
        const snapshots: string[] = [];
        const writes: string[] = [];
        const persistence = new (class extends TestPersistence {
            public override setStorageState(room: string, state: string): Promise<void> {
                writes.push(state);

                return super.setStorageState(room, state);
            }
        })();
        const io = createAuthorizedIO({
            platform: () => new TestPlatform({ persistence }),
            treaty,
        });
        const server = io.server({
            getInitialStorage: () => null,
            onStorageSnapshot: ({ encodedState }) => {
                if (encodedState) snapshots.push(encodedState);
            },
        });
        server.storageEdits.subscribe(() => undefined);
        const ioRoom = server.createRoom("storage-state-readonly");
        const room = manageSessions(ioRoom);
        const socket = new TestSocket("session-1");

        await registerAuthorized(room, socket, { io });
        await initialize(room, socket);
        await room.__experimental_storage({ senderId: socket.id }).addMessage({ text: "one" });
        await waitForStorageSnapshot();

        const writesBefore = writes.length;
        const snapshotsBefore = snapshots.length;
        const storedBefore = await persistence.getStorageState("storage-state-readonly");

        await expect(room.readStorageState()).resolves.not.toBeNull();

        expect(writes).toHaveLength(writesBefore);
        expect(snapshots).toHaveLength(snapshotsBefore);
        await expect(persistence.getStorageState("storage-state-readonly")).resolves.toBe(
            storedBefore,
        );
    });

    it("does not delete storage-edit outbox rows before a snapshot covers them", async () => {
        const persistence = new TestPersistence();
        const io = createAuthorizedIO({
            platform: () => new TestPlatform({ persistence }),
            treaty,
        });
        const server = io.server({
            getInitialStorage: () => null,
        });
        server.storageEdits.subscribe(() => undefined);
        const roomId = "storage-state-outbox";
        const ioRoom = server.createRoom(roomId);
        const room = manageSessions(ioRoom);
        const socket = new TestSocket("session-1");

        await registerAuthorized(room, socket, { io });
        await initialize(room, socket);
        await room.__experimental_storage({ senderId: socket.id }).addMessage({ text: "one" });

        const state = await room.readStorageState();
        const rows = await persistence.listStorageEdits(roomId);

        expect(state).not.toBeNull();
        expect(rows.length).toBeGreaterThan(0);
        expect(rows.map((row) => row.seq)).toContain(state?.seq);
    });

    it("keeps the covered seq after a snapshot deletes the outbox prefix", async () => {
        const persistence = new TestPersistence();
        const io = createAuthorizedIO({
            platform: () => new TestPlatform({ persistence }),
            treaty,
        });
        const server = io.server({
            getInitialStorage: () => null,
        });
        server.storageEdits.subscribe(() => undefined);
        const roomId = "storage-state-after-snapshot";
        const ioRoom = server.createRoom(roomId);
        const room = manageSessions(ioRoom);
        const socket = new TestSocket("session-1");

        await registerAuthorized(room, socket, { io });
        await initialize(room, socket);
        await room.__experimental_storage({ senderId: socket.id }).addMessage({ text: "one" });
        await waitForStorageSnapshot();

        await expect(persistence.listStorageEdits(roomId)).resolves.toEqual([]);

        const state = await room.readStorageState();
        const cursor = await persistence.getStorageHistory(roomId);

        expect(state?.seq).toBe(cursor?.seq);
        expect(messagesFrom([state?.encodedState ?? ""])).toEqual(["one"]);
    });

    it("returns the same result from RoomFacet as the in-process room", async () => {
        const io = createAuthorizedIO({ treaty });
        const server = io.server({
            getInitialStorage: () => null,
        });
        server.storageEdits.subscribe(() => undefined);
        const ioRoom = server.createRoom("storage-state-facet");
        const room = manageSessions(ioRoom);
        const socket = new TestSocket("session-1");
        const facet = new RoomFacet({
            keepAlive: () => undefined,
            room: ioRoom,
        });

        await registerAuthorized(room, socket, { io });
        await initialize(room, socket);
        await room.__experimental_storage({ senderId: socket.id }).addMessage({ text: "one" });

        const local = await room.readStorageState();
        const hosted = await facet.readStorageState();

        expect(hosted).toEqual(local);
        expect(hosted?.seq).toBeGreaterThan(0);
    });

    it("returns the live document when the listener throws on the first edit", async () => {
        const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
        const persistence = new TestPersistence();
        const io = createAuthorizedIO({
            platform: () => new TestPlatform({ persistence }),
            treaty,
        });
        const server = io.server({
            getInitialStorage: () => null,
        });
        server.storageEdits.subscribe(() => {
            throw new Error("listener failed");
        });
        const roomId = "storage-state-throw";
        const ioRoom = server.createRoom(roomId);
        const room = manageSessions(ioRoom);
        const socket = new TestSocket("session-1");

        await registerAuthorized(room, socket, { io });
        await initialize(room, socket);
        await room.__experimental_storage({ senderId: socket.id }).addMessage({ text: "one" });

        const state = await room.readStorageState();
        const rows = await persistence.listStorageEdits(roomId);

        expect(state).not.toBeNull();
        expect(state?.seq).toBe(1);
        expect(messagesFrom([state?.encodedState ?? ""])).toEqual(["one"]);
        expect(rows[0]?.accepted).toBe(false);
        errors.mockRestore();
    });

    it("returns encoded state when the room has no edit log", async () => {
        const io = createAuthorizedIO({ treaty });
        const server = io.server({
            getInitialStorage: () => savedDocument(),
        });
        const ioRoom = server.createRoom("storage-state-no-listener");
        const room = manageSessions(ioRoom);

        await ioRoom["~"].whenReady();

        const state = await room.readStorageState();

        expect(state).not.toBeNull();
        expect(state?.seq).toBe(0);
        expect(messagesFrom([state?.encodedState ?? ""])).toEqual(["saved"]);
        expect(state?.stateVector.length).toBeGreaterThan(0);
    });

    it("reads the document after a prepared treaty write", async () => {
        const gate = deferred<void>();
        const local = createTreaty({
            user: testAuthorizeUser,
            presence,
            storage,
        });
        const addPrepared = local.procedure.storage
            .input(z.object({ text: z.string() }))
            .prepare(async ({ text }) => {
                await gate.promise;

                return text;
            })
            .resolve((_data, { storage: docStorage }, loaded) => {
                docStorage.messages.push([loaded]);
            });
        const preparedTreaty = local.router({ addPrepared });
        const io = createAuthorizedIO({ treaty: preparedTreaty });
        const server = io.server({
            getInitialStorage: () => null,
        });
        server.storageEdits.subscribe(() => undefined);
        const ioRoom = server.createRoom("storage-state-prepare");
        const room = manageSessions(ioRoom);
        const socket = new TestSocket("session-1");

        await registerAuthorized(room, socket, { io });
        await initialize(room, socket);

        const write = room.__experimental_storage({ senderId: socket.id }).addPrepared({
            text: "one",
        });
        const read = room.readStorageState();

        gate.resolve();

        const state = await read;

        await write;

        expect(state).not.toBeNull();
        expect(state?.seq).toBe(1);
        expect(messagesFrom([state?.encodedState ?? ""])).toEqual(["one"]);
    });

    it("returns the loaded document after a wake from getInitialStorage", async () => {
        const persistence = new TestPersistence();
        const io = createAuthorizedIO({
            platform: () => new TestPlatform({ persistence }),
            treaty,
        });
        const server = io.server({
            getInitialStorage: () => savedDocument(),
        });
        server.storageEdits.subscribe(() => undefined);
        const first = manageSessions(server.createRoom("storage-state-wake"));
        const socket = new TestSocket("session-1");

        await registerAuthorized(first, socket, { io });
        await first.evictAll();

        const woken = manageSessions(server.createRoom("storage-state-wake"));
        const state = await woken.readStorageState();

        expect(state).not.toBeNull();
        expect(state?.seq).toBe(1);
        expect(messagesFrom([state?.encodedState ?? ""])).toEqual(["saved"]);
    });
});
