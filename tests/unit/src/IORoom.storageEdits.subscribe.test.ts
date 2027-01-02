import { manageSessions } from "@pluv/io";
import { createTreaty } from "@pluv/treaty";
import { describe, expect, it } from "vitest";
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

describe("IORoom storage edits subscribe", () => {
    it("emits base and edit to a subscriber", async () => {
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

    it("captures down when the subscriber asks for it", async () => {
        const subscribed: Edit[][] = [];
        const io = createAuthorizedIO({ treaty });
        const server = io.server({
            getInitialStorage: () => null,
        });

        server.storageEdits.subscribe(
            (event) => {
                subscribed.push([...event.changes]);
            },
            { down: true },
        );

        const room = manageSessions(server.createRoom("storage-edits-subscribe-down"));
        const socket = new TestSocket("session-1");

        await registerAuthorized(room, socket, { io });
        await initialize(room, socket);
        await room.__experimental_storage({ senderId: socket.id }).addMessage({ text: "hello" });
        await waitForStorageSnapshot();

        const edit = subscribed.flat().find((change) => change.kind === "edit");

        expect(edit?.down?.length).toBeGreaterThan(0);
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

    it("rejects a second subscriber", () => {
        const io = createAuthorizedIO({ treaty });
        const server = io.server({
            getInitialStorage: () => null,
        });

        server.storageEdits.subscribe(() => undefined);

        expect(() => server.storageEdits.subscribe(() => undefined)).toThrow(
            "Storage edits already have a subscriber",
        );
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
