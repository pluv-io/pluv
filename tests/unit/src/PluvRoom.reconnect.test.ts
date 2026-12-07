import { ConnectionState, PluvRoom } from "@pluv/client";
import { y } from "@pluv/crdt-yjs/schema";
import { createTreaty } from "@pluv/treaty";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

const HEARTBEAT_INTERVAL_MS = 10_000;
const PONG_TIMEOUT_MS = 2_000;

class FakeWebSocket {
    public static instances: FakeWebSocket[] = [];
    public static readonly OPEN = 1;

    public readonly url: string;
    public readyState = FakeWebSocket.OPEN;

    constructor(url: string) {
        this.url = url;
        FakeWebSocket.instances.push(this);
    }

    public addEventListener(): void {}

    public removeEventListener(): void {}

    public close(): void {
        this.readyState = 3;
    }

    public send(): void {}
}

type LiveSocket = {
    readyState: number;
    sent: string[];
    close: () => void;
    send: (data: string) => void;
    addEventListener: () => void;
    removeEventListener: () => void;
};

type RoomInternal = {
    _closeWs: () => void;
    _heartbeat: () => void;
    _onClose: (event: { code: number; reason: string }) => Promise<void>;
    _onVisibilityChange: () => Promise<void>;
    _state: {
        connection: { state: string };
        webSocket: LiveSocket | null;
    };
};

const createRoom = (options?: { connected?: boolean; reconnectTimeoutMs?: number }) => {
    const treaty = createTreaty({
        user: z.object({ id: z.string() }),
        presence: z.object({}),
        storage: y.schema({ content: y.yText() }),
    }).router({});
    const room = new PluvRoom("reconnect", {
        authEndpoint: "http://127.0.0.1/authorize",
        limits: {},
        presence: treaty.presence,
        storage: treaty.storage,
        treaty,
        initialPresence: {},
        initialStorage: { content: "" },
        wsEndpoint: "ws://127.0.0.1/room",
        ...(typeof options?.reconnectTimeoutMs === "number"
            ? { reconnectTimeoutMs: options.reconnectTimeoutMs }
            : {}),
    });
    const internal = room as unknown as RoomInternal;
    const socket: LiveSocket = {
        readyState: 1,
        sent: [],
        close() {},
        send(data: string) {
            this.sent.push(data);
        },
        addEventListener() {},
        removeEventListener() {},
    };

    if (options?.connected !== false) {
        internal._state.connection.state = ConnectionState.Open;
        internal._state.webSocket = socket;
    }

    return { internal, room, socket };
};

describe("PluvRoom reconnect", () => {
    afterEach(() => {
        FakeWebSocket.instances = [];
        vi.unstubAllGlobals();
        vi.useRealTimers();
    });

    const stubNetwork = () => {
        vi.stubGlobal("WebSocket", FakeWebSocket);
        vi.stubGlobal(
            "fetch",
            vi.fn(async () => new Response("token", { status: 200 })),
        );
    };

    it("opens a new socket after a retryable ping timeout", async () => {
        stubNetwork();
        const { internal, room } = createRoom();

        await internal._onClose({ code: 1013, reason: "Ping timed out." });

        expect(FakeWebSocket.instances).toHaveLength(1);
        expect(FakeWebSocket.instances[0]?.url).toContain("token=token");
        expect(room.getConnection().state).toBe(ConnectionState.Connecting);
    });

    it("stays closed after a normal close", async () => {
        stubNetwork();
        const { internal, room } = createRoom();

        await internal._onClose({ code: 1000, reason: "" });

        expect(FakeWebSocket.instances).toHaveLength(0);
        expect(room.getConnection().state).toBe(ConnectionState.Closed);
    });

    it("opens a new socket when a heartbeat pong times out", async () => {
        stubNetwork();
        vi.useFakeTimers({
            toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"],
        });
        const { internal, room } = createRoom();

        internal._heartbeat();
        await vi.advanceTimersByTimeAsync(PONG_TIMEOUT_MS);

        expect(FakeWebSocket.instances).toHaveLength(1);
        expect(room.getConnection().state).toBe(ConnectionState.Connecting);
    });

    it("stops the visibility heartbeat when the socket closes", async () => {
        vi.useFakeTimers({
            toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"],
        });
        vi.stubGlobal("document", { visibilityState: "visible" });
        vi.stubGlobal("window", {
            addEventListener() {},
            removeEventListener() {},
        });
        const { internal, socket } = createRoom();

        await internal._onVisibilityChange();
        internal._closeWs();
        await vi.advanceTimersByTimeAsync(HEARTBEAT_INTERVAL_MS);

        expect(socket.sent).toEqual([]);
    });

    it("retries authorization inside the configured delay", async () => {
        const assertDelay = async (configuredMs: number, delayMs: number) => {
            vi.useFakeTimers({
                toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"],
            });

            try {
                const fetchMock = vi.fn(async () => new Response("no", { status: 401 }));

                vi.stubGlobal("fetch", fetchMock);
                vi.stubGlobal("WebSocket", FakeWebSocket);
                const { room } = createRoom({
                    connected: false,
                    reconnectTimeoutMs: configuredMs,
                });

                await room.connect({ metadata: {} });
                expect(fetchMock).toHaveBeenCalledTimes(1);

                await vi.advanceTimersByTimeAsync(delayMs - 1);
                expect(fetchMock).toHaveBeenCalledTimes(1);

                await vi.advanceTimersByTimeAsync(1);
                expect(fetchMock).toHaveBeenCalledTimes(2);
            } finally {
                vi.useRealTimers();
            }
        };

        await assertDelay(500, 1_000);
        await assertDelay(5_000, 5_000);
        await assertDelay(90_000, 60_000);
    });
});
