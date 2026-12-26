import { manageSessions } from "@pluv/io";
import { createTreaty } from "@pluv/treaty";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
    createAuthorizedIO,
    registerAuthorized,
    TestPersistence,
    TestPlatform,
    TestSocket,
    testAuthorizeUser,
    tick,
    waitForStorageSnapshot,
} from "./__utils__";
import {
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

const kindsAndSeqs = (batches: Edit[][]): { kind: Edit["kind"]; seq: number }[] =>
    batches.flat().map((change) => ({ kind: change.kind, seq: change.seq }));

describe("IORoom storage edits subscribe", () => {
    it("emits base and edit to a subscriber when onStorageEdits is omitted", async () => {
        const subscribed: Edit[][] = [];
        const saved = savedDocument();
        const io = createAuthorizedIO({ treaty });
        const server = io.server({
            getInitialStorage: () => saved,
        });

        server.storageEdits.subscribe((event) => {
            subscribed.push([...event.changes]);
        });

        const room = manageSessions(server.createRoom("storage-edits-subscribe-only"));
        const socket = new TestSocket("session-1");

        await registerAuthorized(room, socket, { io });

        expect(subscribed).toHaveLength(1);
        expect(subscribed[0]?.[0]?.kind).toBe("base");
        expect(subscribed[0]?.[0]?.seq).toBe(1);
        expect(messagesFrom([subscribed[0]?.[0]?.update ?? ""])).toEqual(["saved"]);

        await initialize(room, socket);
        await room.__experimental_storage({ senderId: socket.id }).addMessage({ text: "later" });
        await waitForStorageSnapshot();

        const edit = subscribed[1]?.[0];

        expect(subscribed).toHaveLength(2);
        expect(edit?.kind).toBe("edit");
        expect(edit?.seq).toBe(2);
        expect(edit?.procedure).toBe("addMessage");
        expect(messagesFrom([subscribed[0]?.[0]?.update ?? "", edit?.update ?? ""])).toEqual([
            "saved",
            "later",
        ]);
    });

    it("still delivers to onStorageEdits when no subscriber is set", async () => {
        const serverEdits: Edit[][] = [];
        const saved = savedDocument();
        const io = createAuthorizedIO({ treaty });
        const server = io.server({
            getInitialStorage: () => saved,
            onStorageEdits: (event) => {
                serverEdits.push([...event.changes]);
            },
        });
        const room = manageSessions(server.createRoom("storage-edits-subscribe-server"));
        const socket = new TestSocket("session-1");

        await registerAuthorized(room, socket, { io });
        await initialize(room, socket);
        await room.__experimental_storage({ senderId: socket.id }).addMessage({ text: "later" });
        await waitForStorageSnapshot();

        expect(kindsAndSeqs(serverEdits)).toEqual([
            { kind: "base", seq: 1 },
            { kind: "edit", seq: 2 },
        ]);
    });

    it("delivers the same base and edit records to onStorageEdits and a subscriber", async () => {
        const serverEdits: Edit[][] = [];
        const subscribed: Edit[][] = [];
        const saved = savedDocument();
        const io = createAuthorizedIO({ treaty });
        const server = io.server({
            getInitialStorage: () => saved,
            onStorageEdits: (event) => {
                serverEdits.push([...event.changes]);
            },
        });

        server.storageEdits.subscribe((event) => {
            subscribed.push([...event.changes]);
        });

        const room = manageSessions(server.createRoom("storage-edits-subscribe-both"));
        const socket = new TestSocket("session-1");

        await registerAuthorized(room, socket, { io });
        await initialize(room, socket);
        await room.__experimental_storage({ senderId: socket.id }).addMessage({ text: "later" });
        await waitForStorageSnapshot();

        expect(kindsAndSeqs(serverEdits)).toEqual([
            { kind: "base", seq: 1 },
            { kind: "edit", seq: 2 },
        ]);
        expect(subscribed).toEqual(serverEdits);
    });

    it("still delivers to a subscriber when the onStorageEdits listener throws", async () => {
        const serverEdits: Edit[][] = [];
        const subscribed: Edit[][] = [];
        const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
        const saved = savedDocument();
        const persistence = new TestPersistence();
        const io = createAuthorizedIO({
            platform: () => new TestPlatform({ persistence }),
            treaty,
        });
        let failServer = true;
        const server = io.server({
            getInitialStorage: () => saved,
            onStorageEdits: (event) => {
                serverEdits.push([...event.changes]);

                if (failServer) throw new Error("onStorageEdits listener failed");
            },
        });

        server.storageEdits.subscribe((event) => {
            subscribed.push([...event.changes]);
        });

        const roomId = "storage-edits-subscribe-server-throw";
        const room = manageSessions(server.createRoom(roomId));

        await expect(registerAuthorized(room, new TestSocket("session-1"), { io })).rejects.toThrow(
            "onStorageEdits listener failed",
        );
        expect(serverEdits.length).toBeGreaterThan(0);
        expect(subscribed).toEqual(serverEdits);
        expect(subscribed[0]?.[0]?.kind).toBe("base");
        expect(subscribed[0]?.[0]?.seq).toBe(1);
        await expect(persistence.listStorageEdits(roomId)).resolves.toEqual([
            expect.objectContaining({ accepted: false, kind: "base", seq: 1 }),
        ]);

        const delivered = subscribed.length;

        failServer = false;

        await registerAuthorized(room, new TestSocket("session-2"), { io });

        expect(serverEdits.length).toBeGreaterThan(delivered);
        expect(subscribed).toEqual(serverEdits);
        expect(subscribed.at(-1)?.[0]?.seq).toBe(1);
        errors.mockRestore();
    });

    it("still delivers to onStorageEdits when the subscriber throws", async () => {
        const serverEdits: Edit[][] = [];
        const subscribed: Edit[][] = [];
        const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
        const saved = savedDocument();
        const persistence = new TestPersistence();
        const io = createAuthorizedIO({
            platform: () => new TestPlatform({ persistence }),
            treaty,
        });
        let failSubscriber = true;
        const server = io.server({
            getInitialStorage: () => saved,
            onStorageEdits: (event) => {
                serverEdits.push([...event.changes]);
            },
        });

        server.storageEdits.subscribe((event) => {
            subscribed.push([...event.changes]);

            if (failSubscriber) throw new Error("subscriber failed");
        });

        const roomId = "storage-edits-subscribe-throw";
        const room = manageSessions(server.createRoom(roomId));

        await expect(registerAuthorized(room, new TestSocket("session-1"), { io })).rejects.toThrow(
            "subscriber failed",
        );
        expect(serverEdits.length).toBeGreaterThan(0);
        expect(subscribed).toEqual(serverEdits);
        expect(serverEdits[0]?.[0]?.kind).toBe("base");
        expect(serverEdits[0]?.[0]?.seq).toBe(1);
        await expect(persistence.listStorageEdits(roomId)).resolves.toEqual([
            expect.objectContaining({ accepted: false, kind: "base", seq: 1 }),
        ]);

        const delivered = serverEdits.length;

        failSubscriber = false;

        await registerAuthorized(room, new TestSocket("session-2"), { io });

        expect(serverEdits.length).toBeGreaterThan(delivered);
        expect(subscribed).toEqual(serverEdits);
        expect(serverEdits.at(-1)?.[0]?.seq).toBe(1);
        errors.mockRestore();
    });

    it("writes no edit rows after unsubscribe before createRoom", async () => {
        const persistence = new TestPersistence();
        const roomId = "storage-edits-subscribe-unsub";
        const io = createAuthorizedIO({
            platform: () => new TestPlatform({ persistence }),
            treaty,
        });
        const server = io.server({
            getInitialStorage: () => savedDocument(),
        });
        const unsubscribe = server.storageEdits.subscribe(() => undefined);

        unsubscribe();

        const room = manageSessions(server.createRoom(roomId));
        const socket = new TestSocket("session-1");

        await tick();
        await registerAuthorized(room, socket, { io });
        await initialize(room, socket);
        await room.__experimental_storage({ senderId: socket.id }).addMessage({ text: "later" });
        await waitForStorageSnapshot();
        await expect(persistence.listStorageEdits(roomId)).resolves.toEqual([]);
    });

    it("rejects subscribe after a room has been created", () => {
        const io = createAuthorizedIO({ treaty });
        const server = io.server({
            getInitialStorage: () => null,
        });

        server.createRoom("storage-edits-subscribe-late");

        expect(() => server.storageEdits.subscribe(() => undefined)).toThrow(
            "Subscribe to storage edits before creating a room",
        );
    });
});
