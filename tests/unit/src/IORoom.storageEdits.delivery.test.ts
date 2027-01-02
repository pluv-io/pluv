import { manageSessions, type StorageHistoryCursor } from "@pluv/io";
import { createTreaty } from "@pluv/treaty";
import { Doc as YDoc } from "yjs";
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

describe("IORoom storage edit delivery", () => {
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
        });
        server.storageEdits.subscribe((event) => {
            batches.push([...event.changes]);
        });
        const roomId = "storage-edits-base-retry";
        const first = manageSessions(server.createRoom(roomId));

        await expect(
            registerAuthorized(first, new TestSocket("session-1"), { io }),
        ).rejects.toThrow("base history failed");
        expect(batches).toEqual([]);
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
        });
        server.storageEdits.subscribe((event) => {
            batches.push([...event.changes]);
        });
        const roomId = "storage-edits-base-same-room";
        const room = manageSessions(server.createRoom(roomId));

        await expect(registerAuthorized(room, new TestSocket("session-1"), { io })).rejects.toThrow(
            "base history failed",
        );
        expect(batches).toEqual([]);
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

    it("sends the stored base when its history write lands before the listener", async () => {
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
        });
        server.storageEdits.subscribe((event) => {
            batches.push([...event.changes]);
        });
        const roomId = "storage-edits-base-landed";
        const room = manageSessions(server.createRoom(roomId));

        // The room starts opening as it is created. That attempt lands the base
        // and throws before register waits, so register opens again and sends it.
        await tick();
        await registerAuthorized(room, new TestSocket("session-1"), { io });

        expect(batches.map((batch) => batch.map((change) => change.kind))).toEqual([["base"]]);
        expect(batches[0]?.[0]?.seq).toBe(1);
        await expect(persistence.getStorageHistory(roomId)).resolves.toEqual({
            baseRecorded: true,
            seq: 1,
        });

        persistence.failLandedBase = false;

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
        });
        server.storageEdits.subscribe((event) => {
            if (fail && event.changes.some((change) => change.kind === "base")) {
                throw new Error("base listener failed");
            }

            batches.push([...event.changes]);
        });
        const roomId = "storage-edits-base-throw";
        const room = manageSessions(server.createRoom(roomId));

        await expect(registerAuthorized(room, new TestSocket("session-1"), { io })).rejects.toThrow(
            "base listener failed",
        );
        expect(batches).toEqual([]);
        await expect(persistence.getStorageHistory(roomId)).resolves.toEqual({
            baseRecorded: true,
            seq: 1,
        });
        await expect(persistence.listStorageEdits(roomId)).resolves.toEqual([
            expect.objectContaining({ accepted: false, kind: "base", seq: 1 }),
        ]);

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
        });
        server.storageEdits.subscribe((event) => {
            batches.push([...event.changes]);
        });
        const roomId = "storage-edits-reseed";
        const room = manageSessions(server.createRoom(roomId));

        await expect(registerAuthorized(room, new TestSocket("session-1"), { io })).rejects.toThrow(
            "base history failed",
        );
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

    it("sends a thrown batch again with the same seq, and the next edit takes the next seq", async () => {
        const batches: Edit[][] = [];
        const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
        let thrownUpdate = "";
        let thrown = false;
        const io = createAuthorizedIO({ treaty });
        const server = io.server({
            getInitialStorage: () => null,
        });
        server.storageEdits.subscribe((event) => {
            if (!thrown) {
                thrown = true;
                thrownUpdate = event.changes[0]?.update ?? "";
                throw new Error("listener failed");
            }

            batches.push([...event.changes]);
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
        expect(changes.map((change) => change.seq)).toEqual([1, 2]);
        expect(changes.map((change) => change.kind)).toEqual(["edit", "edit"]);
        expect(changes[0]?.update).toBe(thrownUpdate);
        expect(changes[0]?.procedure).toBe("addMessage");
        expect(messagesFrom(changes.map((change) => change.update))).toEqual(["first", "second"]);
        errors.mockRestore();
    });

    it("stores the snapshot after a listener throw and leaves the row unaccepted", async () => {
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
        const roomId = "storage-edits-throw-snapshot";
        const room = manageSessions(server.createRoom(roomId));
        const socket = new TestSocket("session-1");

        await registerAuthorized(room, socket, { io });
        await initialize(room, socket);
        await room.__experimental_storage({ senderId: socket.id }).addMessage({ text: "first" });
        await waitForStorageSnapshot();
        await waitForStorageSnapshot();

        expect(messagesFrom([(await persistence.getStorageState(roomId)) ?? ""])).toEqual([
            "first",
        ]);
        await expect(persistence.listStorageEdits(roomId)).resolves.toEqual([
            expect.objectContaining({ accepted: false, kind: "edit", seq: 1 }),
        ]);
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
        });
        server.storageEdits.subscribe((event) => {
            batches.push([...event.changes]);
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

    it("keeps the stored snapshot when the history write fails while the room closes", async () => {
        const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
        const persistence = new (class extends TestPersistence {
            public failWrites = false;

            public override setStorageHistory(
                room: string,
                cursor: StorageHistoryCursor,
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
        const roomId = "storage-edits-close-history";
        const room = manageSessions(server.createRoom(roomId));
        const socket = new TestSocket("session-1");

        await registerAuthorized(room, socket, { io });
        await initialize(room, socket);
        await room.__experimental_storage({ senderId: socket.id }).addMessage({ text: "first" });
        await waitForStorageSnapshot();

        const stored = async (): Promise<string> =>
            (await persistence.getStorageState(roomId)) ?? "";

        expect(messagesFrom([await stored()])).toEqual(["first"]);

        persistence.failWrites = true;

        await room.__experimental_storage({ senderId: socket.id }).addMessage({ text: "second" });
        await room.evictAll();

        expect(messagesFrom([await stored()])).toEqual(["first"]);
        await expect(persistence.listStorageEdits(roomId)).resolves.toEqual([]);
        errors.mockRestore();
    });

    it("stamps a draft again after the room wakes while the history write was failing", async () => {
        const batches: Edit[][] = [];
        const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
        const persistence = new (class extends TestPersistence {
            public failWrites = true;

            public override setStorageHistory(
                room: string,
                cursor: StorageHistoryCursor,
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
        server.storageEdits.subscribe((event) => {
            batches.push([...event.changes]);
        });
        const roomId = "storage-edits-wake-unstamped";
        const room = manageSessions(server.createRoom(roomId));
        const socket = new TestSocket("session-1");

        await registerAuthorized(room, socket, { io });
        await initialize(room, socket);
        await room.__experimental_storage({ senderId: socket.id }).addMessage({ text: "kept" });
        await room.evictAll();

        expect(batches).toEqual([]);
        await expect(persistence.listStorageEdits(roomId)).resolves.toEqual([]);

        persistence.failWrites = false;

        await registerAuthorized(room, new TestSocket("session-2"), { io });
        await waitForStorageSnapshot();

        const edits = batches.flat().filter((change) => change.kind === "edit");

        expect(edits.map((change) => change.seq)).toEqual([1]);
        expect(edits.map((change) => change.procedure)).toEqual(["addMessage"]);
        expect(messagesFrom(edits.map((change) => change.update))).toEqual(["kept"]);
        expect(messagesFrom([(await persistence.getStorageState(roomId)) ?? ""])).toEqual(["kept"]);
        errors.mockRestore();
    });

    it("does not assign a new seq when a landed edit is still in the log on wake", async () => {
        const batches: Edit[][] = [];
        const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
        const persistence = new (class extends TestPersistence {
            public failLanded = true;

            public override async setStorageHistory(
                room: string,
                cursor: StorageHistoryCursor,
            ): Promise<void> {
                await super.setStorageHistory(room, cursor);

                if (this.failLanded && cursor.seq > 0) throw new Error("history landed");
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
        const roomId = "storage-edits-wake-landed";
        const room = manageSessions(server.createRoom(roomId));
        const socket = new TestSocket("session-1");

        await registerAuthorized(room, socket, { io });
        await initialize(room, socket);
        await room.__experimental_storage({ senderId: socket.id }).addMessage({ text: "kept" });
        await room.evictAll();

        expect(batches).toEqual([]);
        await expect(persistence.listStorageEdits(roomId)).resolves.toEqual([
            expect.objectContaining({ seq: 1, accepted: false }),
        ]);

        persistence.failLanded = false;

        await registerAuthorized(room, new TestSocket("session-2"), { io });
        await waitForStorageSnapshot();

        const edits = batches.flat().filter((change) => change.kind === "edit");

        expect(edits.map((change) => change.seq)).toEqual([1]);
        expect(messagesFrom(edits.map((change) => change.update))).toEqual(["kept"]);
        expect(messagesFrom([(await persistence.getStorageState(roomId)) ?? ""])).toEqual(["kept"]);
        await expect(persistence.listStorageEdits(roomId)).resolves.toEqual([]);
        errors.mockRestore();
    });

    it("does not send a stored edit again from the in-memory queue", async () => {
        const batches: Edit[][] = [];
        const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
        let fail = true;
        const persistence = new TestPersistence();
        const io = createAuthorizedIO({
            platform: () => new TestPlatform({ persistence }),
            treaty,
        });
        const server = io.server({
            getInitialStorage: () => null,
        });
        server.storageEdits.subscribe((event) => {
            if (fail) throw new Error("listener failed");

            batches.push([...event.changes]);
        });
        const roomId = "storage-edits-redelivery";
        const room = manageSessions(server.createRoom(roomId));
        const socket = new TestSocket("session-1");

        await registerAuthorized(room, socket, { io });
        await initialize(room, socket);
        await room.__experimental_storage({ senderId: socket.id }).addMessage({ text: "first" });
        await waitForStorageSnapshot();

        expect(batches).toEqual([]);
        await expect(persistence.listStorageEdits(roomId)).resolves.toEqual([
            expect.objectContaining({ accepted: false, kind: "edit", seq: 1 }),
        ]);

        await room.evictAll();

        fail = false;

        const next = new TestSocket("session-2");

        await registerAuthorized(room, next, { io });

        expect(batches.map((batch) => batch.map((change) => change.seq))).toEqual([[1]]);

        await initialize(room, next);
        await room.__experimental_storage({ senderId: next.id }).addMessage({ text: "second" });
        await waitForStorageSnapshot();

        expect(batches.map((batch) => batch.map((change) => change.seq))).toEqual([[1], [2]]);
        errors.mockRestore();
    });

    it("applies a stamped edit before a draft when the snapshot never stored it", async () => {
        const batches: Edit[][] = [];
        const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
        const persistence = new (class extends TestPersistence {
            public allowSnapshot = false;
            public failWrites = false;

            public override setStorageHistory(
                room: string,
                cursor: StorageHistoryCursor,
            ): Promise<void> {
                if (this.failWrites) return Promise.reject(new Error("history write failed"));

                return super.setStorageHistory(room, cursor);
            }

            public override setStorageState(room: string, state: string): Promise<void> {
                if (!this.allowSnapshot) return Promise.reject(new Error("snapshot blocked"));

                return super.setStorageState(room, state);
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
        const roomId = "storage-edits-wake-stamped-parent";
        const room = manageSessions(server.createRoom(roomId));
        const socket = new TestSocket("session-1");

        await registerAuthorized(room, socket, { io });
        await initialize(room, socket);
        await room.__experimental_storage({ senderId: socket.id }).addMessage({ text: "first" });
        await waitForStorageSnapshot();

        await expect(persistence.listStorageEdits(roomId)).resolves.toEqual([
            expect.objectContaining({ accepted: true, kind: "edit", seq: 1 }),
        ]);
        await expect(persistence.getStorageState(roomId)).resolves.toBeNull();

        persistence.failWrites = true;

        await room.__experimental_storage({ senderId: socket.id }).addMessage({ text: "second" });
        await room.evictAll();

        persistence.allowSnapshot = true;
        persistence.failWrites = false;

        await registerAuthorized(room, new TestSocket("session-2"), { io });
        await waitForStorageSnapshot();

        expect(messagesFrom([(await persistence.getStorageState(roomId)) ?? ""])).toEqual([
            "first",
            "second",
        ]);
        errors.mockRestore();
    });

    it("saves an accepted edit the restored snapshot did not contain", async () => {
        const batches: Edit[][] = [];
        const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
        const persistence = new (class extends TestPersistence {
            public allowSnapshot = true;

            public override setStorageState(room: string, state: string): Promise<void> {
                if (!this.allowSnapshot) return Promise.reject(new Error("snapshot blocked"));

                return super.setStorageState(room, state);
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
        const roomId = "storage-edits-older-snapshot";
        const room = manageSessions(server.createRoom(roomId));
        const socket = new TestSocket("session-1");

        await registerAuthorized(room, socket, { io });
        await initialize(room, socket);
        await room.__experimental_storage({ senderId: socket.id }).addMessage({ text: "first" });
        await waitForStorageSnapshot();

        expect(messagesFrom([(await persistence.getStorageState(roomId)) ?? ""])).toEqual([
            "first",
        ]);
        await expect(persistence.listStorageEdits(roomId)).resolves.toEqual([]);

        persistence.allowSnapshot = false;
        await room.__experimental_storage({ senderId: socket.id }).addMessage({ text: "second" });
        await waitForStorageSnapshot();

        const waiting = await persistence.listStorageEdits(roomId);

        expect(waiting.map((row) => ({ accepted: row.accepted, kind: row.kind }))).toEqual([
            { accepted: true, kind: "edit" },
        ]);
        expect(messagesFrom([(await persistence.getStorageState(roomId)) ?? ""])).toEqual([
            "first",
        ]);

        await room.evictAll();

        const restarted = manageSessions(server.createRoom(roomId));

        await registerAuthorized(restarted, new TestSocket("session-2"), { io });

        expect(batches.flat().filter((change) => change.seq === waiting[0]?.seq)).toHaveLength(2);
        await expect(persistence.listStorageEdits(roomId)).resolves.toEqual(waiting);
        expect(messagesFrom([(await persistence.getStorageState(roomId)) ?? ""])).toEqual([
            "first",
        ]);

        persistence.allowSnapshot = true;
        await waitForStorageSnapshot();

        expect(messagesFrom([(await persistence.getStorageState(roomId)) ?? ""])).toEqual([
            "first",
            "second",
        ]);
        await expect(persistence.listStorageEdits(roomId)).resolves.toEqual([]);
        errors.mockRestore();
    });

    it("keeps an accepted edit when the listener applies it before the snapshot matches", async () => {
        const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
        const docs: { applyEncodedState: (params: { update: string }) => unknown }[] = [];
        const schema = storage as unknown as {
            getEmpty: () => { applyEncodedState: (params: { update: string }) => unknown };
        };
        const originalGetEmpty = schema.getEmpty.bind(storage);
        const persistence = new (class extends TestPersistence {
            public allowSnapshot = true;

            public override setStorageState(room: string, state: string): Promise<void> {
                if (!this.allowSnapshot) return Promise.reject(new Error("snapshot blocked"));

                return super.setStorageState(room, state);
            }
        })();
        let applyOnDeliver = false;
        const io = createAuthorizedIO({
            platform: () => new TestPlatform({ persistence }),
            treaty,
        });
        const server = io.server({
            getInitialStorage: () => null,
        });
        server.storageEdits.subscribe((event) => {
            if (!applyOnDeliver) return;

            const update = event.changes.find((change) => change.kind === "edit")?.update;
            const doc = docs.at(-1);

            if (update && doc) doc.applyEncodedState({ update });
        });
        const roomId = "storage-edits-settle-live-doc";
        const room = manageSessions(server.createRoom(roomId));
        const socket = new TestSocket("session-1");

        await registerAuthorized(room, socket, { io });
        await initialize(room, socket);
        await room.__experimental_storage({ senderId: socket.id }).addMessage({ text: "first" });
        await waitForStorageSnapshot();

        persistence.allowSnapshot = false;
        await room.__experimental_storage({ senderId: socket.id }).addMessage({ text: "second" });
        await waitForStorageSnapshot();

        const waiting = await persistence.listStorageEdits(roomId);

        expect(waiting.map((row) => ({ accepted: row.accepted, kind: row.kind }))).toEqual([
            { accepted: true, kind: "edit" },
        ]);

        await room.evictAll();

        schema.getEmpty = () => {
            const doc = originalGetEmpty();

            docs.push(doc);

            return doc;
        };
        applyOnDeliver = true;

        try {
            const restarted = manageSessions(server.createRoom(roomId));

            await registerAuthorized(restarted, new TestSocket("session-2"), { io });

            await expect(persistence.listStorageEdits(roomId)).resolves.toEqual(waiting);
            expect(messagesFrom([(await persistence.getStorageState(roomId)) ?? ""])).toEqual([
                "first",
            ]);
        } finally {
            schema.getEmpty = originalGetEmpty;
            errors.mockRestore();
        }
    });

    it("finishes register when a stored edit cannot be decoded", async () => {
        const batches: Edit[][] = [];
        const persistence = new TestPersistence();
        const roomId = "storage-edits-bad-blob";
        const kept = incremental((doc) => {
            doc.getArray("messages").push(["kept"]);
        });
        const truncated = Buffer.from([1, 2, 3, 4]).toString("base64");

        await persistence.appendStorageEdits(roomId, { baseRecorded: false, seq: 2 }, [
            {
                accepted: true,
                down: "",
                input: { isTooLarge: false, isTruncated: false, omittedKeys: [], value: null },
                kind: "edit",
                operator: null,
                procedure: null,
                seq: 1,
                stateVector: null,
                update: truncated,
                user: null,
                version: [],
            },
            {
                accepted: true,
                down: "",
                input: { isTooLarge: false, isTruncated: false, omittedKeys: [], value: null },
                kind: "edit",
                operator: null,
                procedure: null,
                seq: 2,
                stateVector: null,
                update: kept,
                user: null,
                version: endClocks(kept),
            },
        ]);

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
        const room = manageSessions(server.createRoom(roomId));

        await registerAuthorized(room, new TestSocket("session-1"), { io });
        await waitForStorageSnapshot();

        expect(batches.flat().map((change) => change.seq)).toEqual([1, 2]);
        expect(messagesFrom([(await persistence.getStorageState(roomId)) ?? ""])).toEqual(["kept"]);
        await expect(persistence.listStorageEdits(roomId)).resolves.toEqual([
            expect.objectContaining({ seq: 1, update: truncated }),
            expect.objectContaining({ seq: 2, update: kept }),
        ]);

        await room.evictAll();

        const restarted = manageSessions(server.createRoom(roomId));

        await registerAuthorized(restarted, new TestSocket("session-2"), { io });

        expect(batches.flat().map((change) => change.seq)).toEqual([1, 2, 1, 2]);
        await expect(persistence.listStorageEdits(roomId)).resolves.toEqual([
            expect.objectContaining({ seq: 1, update: truncated }),
            expect.objectContaining({ seq: 2, update: kept }),
        ]);
    });

    it("delivers a stamped edit when the next history write fails", async () => {
        const batches: Edit[][] = [];
        const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
        const heard = deferred<void>();
        let stampFailed = false;
        const persistence = new (class extends TestPersistence {
            public failWrites = false;

            public override setStorageHistory(
                room: string,
                cursor: StorageHistoryCursor,
            ): Promise<void> {
                if (this.failWrites) {
                    stampFailed = true;

                    return Promise.reject(new Error("history write failed"));
                }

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
        server.storageEdits.subscribe((event) => {
            if (!stampFailed) {
                heard.resolve();
                throw new Error("listener failed");
            }

            batches.push([...event.changes]);
        });
        const room = manageSessions(server.createRoom("storage-edits-deliver-stamped"));
        const socket = new TestSocket("session-1");

        await registerAuthorized(room, socket, { io });
        await initialize(room, socket);
        await room.__experimental_storage({ senderId: socket.id }).addMessage({ text: "first" });
        await heard.promise;

        persistence.failWrites = true;

        await room.__experimental_storage({ senderId: socket.id }).addMessage({ text: "second" });
        await waitForStorageSnapshot();

        expect(batches.flat().map((change) => change.seq)).toEqual([1]);
        expect(messagesFrom(batches.flat().map((change) => change.update))).toEqual(["first"]);

        persistence.failWrites = false;
        await waitForStorageSnapshot();

        const changes = batches.flat();

        expect(changes.map((change) => change.seq)).toEqual([1, 2]);
        expect(messagesFrom(changes.map((change) => change.update))).toEqual(["first", "second"]);
        errors.mockRestore();
    });

    it("keeps an accepted edit until the snapshot is stored, and a restart sends that seq", async () => {
        const batches: Edit[][] = [];
        const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
        const persistence = new (class extends TestPersistence {
            public blockSnapshot = true;

            public override setStorageState(room: string, state: string): Promise<void> {
                if (this.blockSnapshot) return Promise.reject(new Error("snapshot blocked"));

                return super.setStorageState(room, state);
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
        const roomId = "storage-edits-accepted-restart";
        const room = manageSessions(server.createRoom(roomId));
        const socket = new TestSocket("session-1");

        await registerAuthorized(room, socket, { io });
        await initialize(room, socket);
        await room.__experimental_storage({ senderId: socket.id }).addMessage({ text: "first" });
        await waitForStorageSnapshot();

        const waiting = await persistence.listStorageEdits(roomId);

        expect(waiting.map((row) => ({ accepted: row.accepted, seq: row.seq }))).toEqual([
            { accepted: true, seq: 1 },
        ]);
        await expect(persistence.getStorageState(roomId)).resolves.toBeNull();

        const update = waiting[0]?.update ?? "";

        await room.evictAll();

        const second = manageSessions(server.createRoom(roomId));

        await registerAuthorized(second, new TestSocket("session-2"), { io });

        expect(batches.flat().map((change) => change.seq)).toEqual([1, 1]);
        expect(batches.flat()[1]?.update).toBe(update);
        persistence.blockSnapshot = false;
        errors.mockRestore();
    });

    it("delivers an unaccepted edit again after the room restarts", async () => {
        const batches: Edit[][] = [];
        const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
        let fail = true;
        const persistence = new TestPersistence();
        const io = createAuthorizedIO({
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
        const roomId = "storage-edits-unaccepted-restart";
        const room = manageSessions(server.createRoom(roomId));
        const socket = new TestSocket("session-1");

        await registerAuthorized(room, socket, { io });
        await initialize(room, socket);
        await room.__experimental_storage({ senderId: socket.id }).addMessage({ text: "first" });
        await waitForStorageSnapshot();

        const waiting = await persistence.listStorageEdits(roomId);

        expect(waiting.map((row) => ({ accepted: row.accepted, seq: row.seq }))).toEqual([
            { accepted: false, seq: 1 },
        ]);

        const update = waiting[0]?.update ?? "";

        await room.evictAll();
        fail = false;

        const second = manageSessions(server.createRoom(roomId));

        await registerAuthorized(second, new TestSocket("session-2"), { io });

        expect(batches.flat().map((change) => change.seq)).toEqual([1]);
        expect(batches.flat()[0]?.update).toBe(update);
        expect(messagesFrom([update])).toEqual(["first"]);
        errors.mockRestore();
    });

    it("leaves register unfinished when a resent edit's listener throws", async () => {
        const batches: Edit[][] = [];
        const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
        let fail = true;
        const persistence = new TestPersistence();
        const io = createAuthorizedIO({
            platform: () => new TestPlatform({ persistence }),
            treaty,
        });
        const server = io.server({
            getInitialStorage: () => null,
        });
        server.storageEdits.subscribe((event) => {
            if (fail && event.changes.some((change) => change.kind === "edit")) {
                throw new Error("edit listener failed");
            }

            batches.push([...event.changes]);
        });
        const roomId = "storage-edits-replay-throw";
        const room = manageSessions(server.createRoom(roomId));
        const socket = new TestSocket("session-1");

        await registerAuthorized(room, socket, { io });
        await initialize(room, socket);
        await room.__experimental_storage({ senderId: socket.id }).addMessage({ text: "first" });
        await waitForStorageSnapshot();

        await expect(persistence.listStorageEdits(roomId)).resolves.toEqual([
            expect.objectContaining({ accepted: false, kind: "edit", seq: 1 }),
        ]);

        await room.evictAll();

        const restarted = manageSessions(server.createRoom(roomId));

        await expect(
            registerAuthorized(restarted, new TestSocket("session-2"), { io }),
        ).rejects.toThrow("edit listener failed");
        expect(batches).toEqual([]);
        await expect(persistence.listStorageEdits(roomId)).resolves.toEqual([
            expect.objectContaining({ accepted: false, kind: "edit", seq: 1 }),
        ]);

        fail = false;

        await registerAuthorized(restarted, new TestSocket("session-3"), { io });

        expect(batches.flat().map((change) => ({ kind: change.kind, seq: change.seq }))).toEqual([
            { kind: "edit", seq: 1 },
        ]);
        errors.mockRestore();
    });

    it("drops stored edits after the snapshot and a restart continues from that seq", async () => {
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
        const roomId = "storage-edits-drop-after-snapshot";
        const room = manageSessions(server.createRoom(roomId));
        const socket = new TestSocket("session-1");

        await registerAuthorized(room, socket, { io });
        await initialize(room, socket);
        await room.__experimental_storage({ senderId: socket.id }).addMessage({ text: "first" });
        await room.__experimental_storage({ senderId: socket.id }).addMessage({ text: "second" });
        await waitForStorageSnapshot();

        expect(batches.flat().map((change) => change.seq)).toEqual([1, 2]);
        expect(messagesFrom(batches.flat().map((change) => change.update))).toEqual([
            "first",
            "second",
        ]);
        await expect(persistence.listStorageEdits(roomId)).resolves.toEqual([]);
        await expect(persistence.getStorageHistory(roomId)).resolves.toEqual({
            baseRecorded: false,
            seq: 2,
        });

        await room.evictAll();

        const second = manageSessions(server.createRoom(roomId));
        const next = new TestSocket("session-2");

        await registerAuthorized(second, next, { io });

        expect(batches.flat().map((change) => change.seq)).toEqual([1, 2]);

        await initialize(second, next);
        await second.__experimental_storage({ senderId: next.id }).addMessage({ text: "third" });
        await waitForStorageSnapshot();

        expect(batches.flat().map((change) => change.seq)).toEqual([1, 2, 3]);
        expect(messagesFrom(batches.flat().map((change) => change.update))).toEqual([
            "first",
            "second",
            "third",
        ]);
        await expect(persistence.listStorageEdits(roomId)).resolves.toEqual([]);
        await expect(persistence.getStorageHistory(roomId)).resolves.toEqual({
            baseRecorded: false,
            seq: 3,
        });
    });

    it("stamps an update that arrives while history is being read", async () => {
        const batches: Edit[][] = [];
        const docs: YDoc[] = [];
        const factory = storage as unknown as { getEmpty(this: unknown): { value: YDoc } };
        const getEmpty = Reflect.get(factory, "getEmpty") as (this: unknown) => { value: YDoc };

        factory.getEmpty = function getEmptyAndKeep(this: unknown) {
            const doc = Reflect.apply(getEmpty, this, []);

            docs.push(doc.value);

            return doc;
        };

        const persistence = new (class extends TestPersistence {
            public inject = false;
            public saved: { messages: string[]; updates: number }[] = [];

            public override listStorageEdits(room: string) {
                const doc = docs.at(-1);

                if (this.inject && doc) {
                    this.inject = false;
                    doc.getArray("messages").push(["raced"]);
                }

                return super.listStorageEdits(room);
            }

            public override setStorageState(room: string, state: string): Promise<void> {
                this.saved.push({
                    messages: messagesFrom([state]),
                    updates: batches.flat().length,
                });

                return super.setStorageState(room, state);
            }
        })();

        try {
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
            const room = manageSessions(server.createRoom("storage-edits-list-race"));
            const socket = new TestSocket("session-1");

            await registerAuthorized(room, socket, { io });
            await initialize(room, socket);
            await room
                .__experimental_storage({ senderId: socket.id })
                .addMessage({ text: "first" });
            persistence.inject = true;
            await waitUntil(() => persistence.saved.length > 0);

            expect(persistence.saved[0]).toEqual({
                messages: ["first", "raced"],
                updates: 2,
            });
        } finally {
            factory.getEmpty = getEmpty;
        }
    });
});
