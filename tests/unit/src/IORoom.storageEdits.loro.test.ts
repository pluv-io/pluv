import { manageSessions } from "@pluv/io";
import { json } from "@pluv/crdt/schema";
import { l } from "@pluv/crdt-loro/schema";
import { createTreaty } from "@pluv/treaty";
import { decodeImportBlobMeta, LoroDoc } from "loro-crdt";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
    createAuthorizedIO,
    registerAuthorized,
    TestPersistence,
    TestPlatform,
    TestSocket,
    testAuthorizeUser,
    waitForStorageSnapshot,
} from "./__utils__";

const presence = z.object({
    selectionId: z.string().nullable(),
});
const storage = l.schema({
    content: l.loroText(),
});
const t = createTreaty({
    user: testAuthorizeUser,
    presence,
    storage,
});
const deleteCharacter = t.procedure.storage
    .input(z.object({}))
    .resolve((_input, { storage: docStorage }) => {
        docStorage.content.delete(0, 1);
    });
const treaty = t.router({ deleteCharacter });

type Edit = {
    down?: string;
    kind: "base" | "edit";
    operator?: { id: string } | null;
    procedure?: string | null;
    seq: number;
    stateVector?: string;
    update: string;
    user?: { id: string } | null;
    version?: readonly (readonly [string, number])[];
};

const endClocks = (update: string): (readonly [string, number])[] => {
    const meta = decodeImportBlobMeta(Buffer.from(update, "base64"), false);

    try {
        return [...meta.partialEndVersionVector.toJSON()]
            .map(([id, clock]) => [id, clock] as const)
            .toSorted((left, right) => (left[0] < right[0] ? -1 : left[0] > right[0] ? 1 : 0));
    } finally {
        meta.partialStartVersionVector.free();
        meta.partialEndVersionVector.free();
    }
};

const savedDocument = (): string => {
    const doc = storage.getInitialized({ content: "saved" });
    const update = doc.getEncodedState();

    doc.destroy();

    return update;
};

const textFrom = (updates: readonly string[]): string => {
    const doc = new LoroDoc();

    try {
        for (const update of updates) {
            doc.import(Buffer.from(update, "base64"));
        }

        return doc.getText("content").toString();
    } finally {
        doc.free();
    }
};

const incremental = (write: (doc: LoroDoc) => void): string => {
    const doc = new LoroDoc();
    const before = doc.oplogVersion();

    try {
        write(doc);
        doc.commit();

        return Buffer.from(doc.export({ mode: "update", from: before })).toString("base64");
    } finally {
        before.free();
        doc.free();
    }
};

const pair = (): { first: string; second: string } => {
    const doc = new LoroDoc();
    const beforeFirst = doc.oplogVersion();

    doc.getText("content").insert(0, "first");
    doc.commit();

    const first = Buffer.from(doc.export({ mode: "update", from: beforeFirst })).toString("base64");
    const beforeSecond = doc.oplogVersion();

    doc.getText("content").insert(5, " second");
    doc.commit();

    const second = Buffer.from(doc.export({ mode: "update", from: beforeSecond })).toString(
        "base64",
    );

    beforeFirst.free();
    beforeSecond.free();
    doc.free();

    return { first, second };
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

describe("IORoom storage edits for Loro", () => {
    it("emits a text delete with its actor", async () => {
        const batches: Edit[][] = [];
        const seed = incremental((doc) => {
            doc.getText("content").insert(0, "hi");
        });
        const io = createAuthorizedIO({ treaty });
        const server = io.server({
            getInitialStorage: () => null,
        });
        server.storageEdits.subscribe((event) => {
            batches.push([...event.changes]);
        });
        const room = manageSessions(server.createRoom("storage-edits-loro-delete"));
        const socket = new TestSocket("session-1");

        await registerAuthorized(room, socket, { io });
        await initialize(room, socket, seed);
        await room.__experimental_storage({ senderId: socket.id }).deleteCharacter({});
        await waitForStorageSnapshot();

        const changes = batches.flat();

        expect(changes.map((change) => change.procedure)).toEqual([null, "deleteCharacter"]);
        expect(changes.map((change) => change.user)).toEqual([
            { id: "session-1" },
            { id: "session-1" },
        ]);
        expect(textFrom(changes.map((change) => change.update))).toBe("i");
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
        const room = manageSessions(server.createRoom("storage-edits-loro-order"));
        const socket = new TestSocket("session-1");

        await registerAuthorized(room, socket, { io });
        await initialize(room, socket);
        await send(room, socket, "$updateStorage", { origin: null, update: second });
        await send(room, socket, "$updateStorage", {
            origin: null,
            procedure: "addMessage",
            update: first,
        });
        await waitForStorageSnapshot();

        const changes = batches.flat();

        expect(changes.map((change) => change.procedure)).toEqual(["addMessage", null]);
        expect(textFrom(changes.map((change) => change.update))).toBe("first second");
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
        const first = manageSessions(server.createRoom("storage-edits-loro-base"));
        const socket = new TestSocket("session-1");

        await registerAuthorized(first, socket, { io });

        const base = batches[0]?.[0];
        const loaded = new LoroDoc();

        loaded.import(Buffer.from(base?.update ?? "", "base64"));

        const version = loaded.oplogVersion();

        expect(batches).toHaveLength(1);
        expect(base?.kind).toBe("base");
        expect(base?.seq).toBe(1);
        expect(textFrom([base?.update ?? ""])).toBe("saved");
        expect(Buffer.from(base?.stateVector ?? "", "base64")).toEqual(
            Buffer.from(version.encode()),
        );
        version.free();
        loaded.free();

        await first.evictAll();

        const second = manageSessions(server.createRoom("storage-edits-loro-base"));
        const next = new TestSocket("session-2");

        await registerAuthorized(second, next, { io });

        expect(batches).toHaveLength(1);

        await initialize(second, next);
        await second.__experimental_storage({ senderId: next.id }).deleteCharacter({});
        await waitForStorageSnapshot();

        const edit = batches[1]?.[0];

        expect(edit?.kind).toBe("edit");
        expect(edit?.seq).toBe(2);
        expect(edit?.procedure).toBe("deleteCharacter");
        expect(edit?.user).toEqual({ id: "session-2" });
        expect(textFrom([saved, edit?.update ?? ""])).toBe("aved");
    });

    it("does not emit a base for an empty load, and a client seed is an edit", async () => {
        const batches: Edit[][] = [];
        const seed = incremental((doc) => {
            doc.getText("content").insert(0, "seed");
        });
        const io = createAuthorizedIO({ treaty });
        const server = io.server({
            getInitialStorage: () => null,
        });
        server.storageEdits.subscribe((event) => {
            batches.push([...event.changes]);
        });
        const room = manageSessions(server.createRoom("storage-edits-loro-empty"));
        const socket = new TestSocket("session-1");

        await registerAuthorized(room, socket, { io });

        expect(batches).toEqual([]);

        await initialize(room, socket, seed);
        await waitForStorageSnapshot();

        const changes = batches.flat();

        expect(changes.map((change) => change.kind)).toEqual(["edit"]);
        expect(changes.map((change) => change.seq)).toEqual([1]);
        expect(changes.map((change) => change.user)).toEqual([{ id: "session-1" }]);
        expect(textFrom(changes.map((change) => change.update))).toBe("seed");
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
        const room = manageSessions(server.createRoom("storage-edits-loro-clocks"));
        const socket = new TestSocket("session-1");
        const seed = incremental((doc) => {
            doc.getText("content").insert(0, "hi");
        });

        await registerAuthorized(room, socket, { io });
        await initialize(room, socket, seed);
        await room.__experimental_storage({ senderId: socket.id }).deleteCharacter({});
        await waitForStorageSnapshot();

        const edit = batches.flat().find((change) => change.procedure === "deleteCharacter");

        expect(edit?.kind).toBe("edit");
        expect(edit?.version).toEqual(endClocks(edit?.update ?? ""));
    });

    it("sends a thrown batch again with the same seq, and the next edit takes the next seq", async () => {
        const batches: Edit[][] = [];
        const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
        const { first, second } = pair();
        let thrown = false;
        let thrownUpdate = "";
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
        const room = manageSessions(server.createRoom("storage-edits-loro-throw"));
        const socket = new TestSocket("session-1");

        await registerAuthorized(room, socket, { io });
        await initialize(room, socket);
        await send(room, socket, "$updateStorage", { origin: null, update: first });
        await waitForStorageSnapshot();
        await send(room, socket, "$updateStorage", { origin: null, update: second });
        await waitForStorageSnapshot();

        const changes = batches.flat();

        expect(thrown).toBe(true);
        expect(changes.map((change) => change.seq)).toEqual([1, 2]);
        expect(changes.map((change) => change.kind)).toEqual(["edit", "edit"]);
        expect(changes[0]?.update).toBe(thrownUpdate);
        expect(textFrom(changes.map((change) => change.update))).toBe("first second");
        errors.mockRestore();
    });

    it("keeps an accepted edit the restored snapshot does not contain", async () => {
        const batches: Edit[][] = [];
        const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
        const seed = incremental((doc) => {
            doc.getText("content").insert(0, "hi");
        });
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
        const roomId = "storage-edits-loro-older-snapshot";
        const room = manageSessions(server.createRoom(roomId));
        const socket = new TestSocket("session-1");

        await registerAuthorized(room, socket, { io });
        await initialize(room, socket, seed);
        await waitForStorageSnapshot();

        const snapshot = await persistence.getStorageState(roomId);

        expect(textFrom(snapshot ? [snapshot] : [])).toBe("hi");
        await expect(persistence.listStorageEdits(roomId)).resolves.toEqual([]);

        persistence.allowSnapshot = false;
        await room.__experimental_storage({ senderId: socket.id }).deleteCharacter({});
        await waitForStorageSnapshot();

        const waiting = await persistence.listStorageEdits(roomId);

        expect(waiting.map((row) => ({ accepted: row.accepted, kind: row.kind }))).toEqual([
            { accepted: true, kind: "edit" },
        ]);

        const kept = waiting[0];

        await room.evictAll();

        const restarted = manageSessions(server.createRoom(roomId));

        await registerAuthorized(restarted, new TestSocket("session-2"), { io });

        expect(batches.flat().filter((change) => change.seq === kept?.seq)).toHaveLength(2);
        expect(batches.flat().at(-1)?.update).toBe(kept?.update);
        await expect(persistence.listStorageEdits(roomId)).resolves.toEqual(waiting);
        expect(textFrom([(await persistence.getStorageState(roomId)) ?? ""])).toBe("hi");

        persistence.allowSnapshot = true;
        await waitForStorageSnapshot();

        expect(textFrom([(await persistence.getStorageState(roomId)) ?? ""])).toBe("i");
        await expect(persistence.listStorageEdits(roomId)).resolves.toEqual([]);
        errors.mockRestore();
    });

    it("puts a compensating down on a Loro edit and restores the previous text", async () => {
        const batches: Edit[][] = [];
        const seed = incremental((doc) => {
            doc.getText("content").insert(0, "hi");
        });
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
        const room = manageSessions(server.createRoom("storage-edits-loro-down"));
        const socket = new TestSocket("session-1");

        await registerAuthorized(room, socket, { io });
        await initialize(room, socket, seed);
        await room.__experimental_storage({ senderId: socket.id }).deleteCharacter({});
        await waitForStorageSnapshot();

        const edit = batches.flat().find((change) => change.procedure === "deleteCharacter");
        const doc = new LoroDoc();

        expect(edit?.down?.length).toBeGreaterThan(0);

        doc.import(Buffer.from(seed, "base64"));
        doc.import(Buffer.from(edit?.update ?? "", "base64"));
        doc.import(Buffer.from(edit?.down ?? "", "base64"));

        expect(doc.getText("content").toString()).toBe("hi");
        doc.free();
    });

    it("restores a deleted Loro map key from down", async () => {
        const batches: Edit[][] = [];
        const mapStorage = l.schema({
            meta: l.loroMap({ title: json.string() }),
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
        const room = manageSessions(server.createRoom("storage-edits-loro-down-map"));
        const socket = new TestSocket("session-1");

        await registerAuthorized(room, socket, { io });
        await initialize(room, socket);
        await room.__experimental_storage({ senderId: socket.id }).putTitle({ title: "hello" });
        await room.__experimental_storage({ senderId: socket.id }).deleteTitle({});
        await waitForStorageSnapshot();

        const edit = batches.flat().find((change) => change.procedure === "deleteTitle");
        const seeded = batches.flat().find((change) => change.procedure === "putTitle");
        const doc = new LoroDoc();

        doc.import(Buffer.from(seeded?.update ?? "", "base64"));
        doc.import(Buffer.from(edit?.update ?? "", "base64"));
        doc.import(Buffer.from(edit?.down ?? "", "base64"));

        expect(doc.getMap("meta").toJSON()).toEqual({ title: "hello" });
        doc.free();
    });
});
