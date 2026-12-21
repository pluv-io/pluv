import { manageSessions } from "@pluv/io";
import { l } from "@pluv/crdt-loro/schema";
import { createTreaty } from "@pluv/treaty";
import { describe, expect, it } from "vitest";
import {
    createAuthorizedIO,
    registerAuthorized,
    TestPersistence,
    TestSocket,
    testAuthorizeUser,
} from "./__utils__";

const storage = l.schema({ content: l.loroText() }).shallowEncodedState();
const treaty = createTreaty({
    user: testAuthorizeUser,
    storage,
});

const lastMessage = (socket: TestSocket, type: string): { type: string; data: any } => {
    const message = socket.messages.findLast((entry) => entry.type === type);

    if (!message) throw new Error(`Missing ${type} message`);

    return message;
};

const textFrom = (encodedState: string): string => {
    const doc = storage.getEmpty().applyEncodedState({ update: encodedState });
    const content = (doc.toJson() as { content?: string }).content ?? "";

    doc.destroy();

    return content;
};

describe("loro shallow IORoom sync", () => {
    it("lets a joiner catch up after the room reloads a shallow snapshot", async () => {
        const persistence = new TestPersistence();
        const source = storage.getInitialized({ content: "saved text" });
        const shallow = source.getEncodedState();

        source.destroy();
        await persistence.setStorageState("loro-shallow", shallow);

        const io = createAuthorizedIO({
            treaty,
            platform: { persistence },
        });
        const server = io.server({ getInitialStorage: async () => null });
        const room = manageSessions(server.createRoom("loro-shallow"));
        const socket = new TestSocket("session-1");
        const joiner = storage.getEmpty();

        await registerAuthorized(room, socket, { io });
        await room.onMessage(socket)({
            data: JSON.stringify({
                type: "$initializeSession",
                data: {
                    presence: {},
                    stateVector: joiner.getStateVector(),
                    update: joiner.getEncodedState(),
                },
            }),
        });

        const received = lastMessage(socket, "$storageReceived").data.state as string;

        joiner.applyEncodedState({ update: received });

        expect(textFrom(shallow)).toBe("saved text");
        expect(joiner.toJson()).toEqual({ content: "saved text" });
        expect(joiner.hasPending()).toBe(false);

        joiner.destroy();
    });

    it("lets a client behind the shallow start catch up after reload", async () => {
        const persistence = new TestPersistence();
        const source = l.schema({ content: l.loroText() }).getInitialized();

        source.transact(() => {
            source.get("content").insert(0, "hello");
        });

        const earlier = source.getEncodedState();

        source.transact(() => {
            source.get("content").insert(5, " world");
        });

        const shallow = storage.getEmpty().applyEncodedState({ update: source.getEncodedState() });
        const saved = shallow.getEncodedState();

        source.destroy();
        shallow.destroy();
        await persistence.setStorageState("loro-shallow-behind", saved);

        const io = createAuthorizedIO({
            treaty,
            platform: { persistence },
        });
        const server = io.server({ getInitialStorage: async () => null });
        const room = manageSessions(server.createRoom("loro-shallow-behind"));
        const socket = new TestSocket("session-1");
        const older = storage.getEmpty().applyEncodedState({ update: earlier });

        await registerAuthorized(room, socket, { io });
        await room.onMessage(socket)({
            data: JSON.stringify({
                type: "$initializeSession",
                data: {
                    presence: {},
                    stateVector: older.getStateVector(),
                    update: earlier,
                },
            }),
        });

        const received = lastMessage(socket, "$storageReceived").data.state as string;

        older.applyEncodedState({ update: received });

        expect(older.toJson()).toEqual({ content: "hello world" });
        expect(older.hasPending()).toBe(false);

        older.destroy();
    });

    it("fills a behind state vector with a snapshot after reload", async () => {
        const persistence = new TestPersistence();
        const source = l.schema({ content: l.loroText() }).getInitialized();

        source.transact(() => {
            source.get("content").insert(0, "hello");
        });

        const earlier = source.getEncodedState();

        source.transact(() => {
            source.get("content").insert(5, " world");
        });

        const shallow = storage.getEmpty().applyEncodedState({ update: source.getEncodedState() });
        const saved = shallow.getEncodedState();

        source.destroy();
        shallow.destroy();
        await persistence.setStorageState("loro-shallow-sync", saved);

        const io = createAuthorizedIO({
            treaty,
            platform: { persistence },
        });
        const server = io.server({ getInitialStorage: async () => null });
        const room = manageSessions(server.createRoom("loro-shallow-sync"));
        const socket = new TestSocket("session-1");
        const older = storage.getEmpty().applyEncodedState({ update: earlier });

        await registerAuthorized(room, socket, { io });
        await room.onMessage(socket)({
            data: JSON.stringify({
                type: "$initializeSession",
                data: {
                    presence: {},
                    stateVector: older.getStateVector(),
                    update: earlier,
                },
            }),
        });
        await room.onMessage(socket)({
            data: JSON.stringify({
                type: "$syncStorage",
                data: { stateVector: older.getStateVector() },
            }),
        });

        const diff = lastMessage(socket, "$storageDiff").data.update as string;

        older.applyEncodedState({ update: diff });

        expect(older.toJson()).toEqual({ content: "hello world" });
        expect(older.hasPending()).toBe(false);

        older.destroy();
    });

    it("keeps the shallow room document when a stale local update arrives", async () => {
        const persistence = new TestPersistence();
        const source = l.schema({ content: l.loroText() }).getInitialized();

        source.transact(() => {
            source.get("content").insert(0, "hello");
        });

        const earlier = source.getEncodedState();
        const local = storage.getInitialized().applyEncodedState({ update: earlier });
        const localUpdate = local.captureUpdate(() => {
            local.get("content").insert(5, " LOCAL");
        });

        source.transact(() => {
            source.get("content").insert(5, " world");
        });

        const shallow = storage.getEmpty().applyEncodedState({ update: source.getEncodedState() });
        const saved = shallow.getEncodedState();

        source.destroy();
        local.destroy();
        shallow.destroy();
        await persistence.setStorageState("loro-shallow-stale", saved);

        if (!localUpdate) throw new Error("Expected a local update");

        const io = createAuthorizedIO({
            treaty,
            platform: { persistence },
        });
        const server = io.server({ getInitialStorage: async () => null });
        const room = manageSessions(server.createRoom("loro-shallow-stale"));
        const socket = new TestSocket("session-1");
        const other = new TestSocket("session-2");
        const joiner = storage.getEmpty();

        await registerAuthorized(room, socket, { io });
        await registerAuthorized(room, other, { io });
        await room.onMessage(socket)({
            data: JSON.stringify({
                type: "$initializeSession",
                data: {
                    presence: {},
                    stateVector: joiner.getStateVector(),
                    update: joiner.getEncodedState(),
                },
            }),
        });
        await room.onMessage(other)({
            data: JSON.stringify({
                type: "$initializeSession",
                data: {
                    presence: {},
                    stateVector: joiner.getStateVector(),
                    update: joiner.getEncodedState(),
                },
            }),
        });
        await room.onMessage(socket)({
            data: JSON.stringify({
                type: "$updateStorage",
                data: { origin: null, update: localUpdate },
            }),
        });

        const received = lastMessage(socket, "$storageReceived").data.state as string;
        const staleBroadcast = (entry: TestSocket): boolean =>
            entry.messages.some(
                (message) =>
                    message.type === "$storageUpdated" && message.data.state === localUpdate,
            );

        joiner.applyEncodedState({ update: received });
        joiner.applyEncodedState({ update: localUpdate });

        await room.onMessage(socket)({
            data: JSON.stringify({
                type: "$syncStorage",
                data: { stateVector: joiner.getStateVector() },
            }),
        });

        const diff = lastMessage(socket, "$storageDiff").data.update as string;

        joiner.applyEncodedState({ update: diff });

        expect(staleBroadcast(socket)).toBe(false);
        expect(staleBroadcast(other)).toBe(false);
        expect(textFrom(saved)).toBe("hello world");
        expect(joiner.toJson()).toEqual({ content: "hello world" });
        expect(joiner.hasPending()).toBe(false);

        joiner.destroy();
    });
});
