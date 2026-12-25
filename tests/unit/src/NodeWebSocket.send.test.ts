import { platformNode } from "@pluv/platform-node";
import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";

class FakeSocket extends EventEmitter {
    public readyState = 1;

    private _onSend: ((error?: Error) => void) | undefined;

    public send(_message: unknown, callback?: (error?: Error) => void): void {
        this._onSend = callback;
    }

    public failSend(error: Error): void {
        this._onSend?.(error);
    }
}

const codedError = (code: string): Error => {
    return Object.assign(new Error(`write ${code}`), { code });
};

const wrapSocket = (socket: FakeSocket) => {
    const platform = platformNode()();

    return platform.convertWebSocket(socket as never, { room: "send-errors" });
};

describe("NodeWebSocket send", () => {
    it("does not throw when a send fails because the client already disconnected", () => {
        const socket = new FakeSocket();
        const webSocket = wrapSocket(socket);

        webSocket.send("hello");

        expect(() => {
            socket.failSend(codedError("EPIPE"));
        }).not.toThrow();
        expect(() => {
            socket.failSend(codedError("ECONNRESET"));
        }).not.toThrow();
    });

    it("does not throw when a send callback reports another error and no error listener is attached", () => {
        const socket = new FakeSocket();
        const webSocket = wrapSocket(socket);

        webSocket.send("hello");

        expect(() => {
            socket.failSend(new Error("send failed"));
        }).not.toThrow();
    });

    it("forwards other send errors to the socket error listener", () => {
        const socket = new FakeSocket();
        const webSocket = wrapSocket(socket);
        const errors: Error[] = [];

        socket.on("error", (error: Error) => {
            errors.push(error);
        });

        webSocket.send("hello");
        socket.failSend(new Error("send failed"));

        expect(errors).toHaveLength(1);
        expect(errors[0]?.message).toBe("send failed");
    });
});
