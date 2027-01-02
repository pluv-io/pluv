import { l } from "@pluv/crdt-loro/schema";
import { manageSessions } from "@pluv/io";
import { createTreaty } from "@pluv/treaty";
import { LoroDoc } from "loro-crdt";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
    createAuthorizedIO,
    registerAuthorized,
    TestPersistence,
    TestPlatform,
    TestSocket,
    testAuthorizeUser,
    waitForStorageSnapshot,
    waitUntil,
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
const addText = t.procedure.storage
    .input(z.object({ text: z.string() }))
    .resolve(({ text }, { storage: docStorage }) => {
        docStorage.content.insert(docStorage.content.length, text);
    });
const treaty = t.router({ addText });

type Edit = {
    kind: "base" | "edit";
    seq: number;
    update: string;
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
): Promise<void> => {
    await send(room, socket, "$initializeSession", {
        presence: { selectionId: null },
        update: null,
    });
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

describe("IORoom storage state for Loro", () => {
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
        const ioRoom = server.createRoom("storage-state-loro");
        const room = manageSessions(ioRoom);
        const socket = new TestSocket("session-1");

        await registerAuthorized(room, socket, { io });
        await initialize(room, socket);
        await room.__experimental_storage({ senderId: socket.id }).addText({ text: "one" });

        const state = await room.readStorageState();

        expect(state).not.toBeNull();
        expect(state?.seq).toBe(batches.flat().at(-1)?.seq);
        expect(textFrom([state?.encodedState ?? ""])).toBe("one");
        expect(state?.stateVector.length).toBeGreaterThan(0);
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
        const ioRoom = server.createRoom("storage-state-loro-replay");
        const room = manageSessions(ioRoom);
        const socket = new TestSocket("session-1");

        await registerAuthorized(room, socket, { io });
        await initialize(room, socket);
        await room.__experimental_storage({ senderId: socket.id }).addText({ text: "one" });

        const state = await room.readStorageState();

        await room.__experimental_storage({ senderId: socket.id }).addText({ text: " two" });
        await room.readStorageState();
        await waitUntil(() => batches.flat().some((change) => change.seq > (state?.seq ?? 0)));

        const later = batches
            .flat()
            .filter((change) => change.seq > (state?.seq ?? 0))
            .map((change) => change.update);

        expect(textFrom([state?.encodedState ?? "", ...later])).toBe("one two");
    });

    it("returns empty for an empty room", async () => {
        const io = createAuthorizedIO({ treaty });
        const server = io.server({
            getInitialStorage: () => null,
        });
        server.storageEdits.subscribe(() => undefined);
        const ioRoom = server.createRoom("storage-state-loro-empty");
        const room = manageSessions(ioRoom);

        await ioRoom["~"].whenReady();

        await expect(room.readStorageState()).resolves.toBeNull();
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
        const roomId = "storage-state-loro-after-snapshot";
        const ioRoom = server.createRoom(roomId);
        const room = manageSessions(ioRoom);
        const socket = new TestSocket("session-1");

        await registerAuthorized(room, socket, { io });
        await initialize(room, socket);
        await room.__experimental_storage({ senderId: socket.id }).addText({ text: "one" });
        await waitForStorageSnapshot();

        await expect(persistence.listStorageEdits(roomId)).resolves.toEqual([]);

        const state = await room.readStorageState();
        const cursor = await persistence.getStorageHistory(roomId);

        expect(state?.seq).toBe(cursor?.seq);
        expect(textFrom([state?.encodedState ?? ""])).toBe("one");
    });
});
