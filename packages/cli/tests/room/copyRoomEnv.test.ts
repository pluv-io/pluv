// oxlint-disable turbo/no-undeclared-env-vars -- fixture keys for copyRoomEnv, not turbo task env
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { copyRoomEnv } from "../../src/room/copyRoomEnv";

const snapshot = (): Record<string, string | undefined> => ({ ...process.env });

const restore = (saved: Record<string, string | undefined>): void => {
    for (const key of Object.keys(process.env)) delete process.env[key];

    Object.assign(process.env, saved);
};

describe("copyRoomEnv", () => {
    let saved: Record<string, string | undefined> = {};

    beforeEach(() => {
        saved = snapshot();
    });

    afterEach(() => {
        restore(saved);
    });

    it("keeps strings, drops other values, and removes stale keys", () => {
        process.env.STALE_ROOM_ENV = "old";

        copyRoomEnv({
            DATABASE_URL: "postgres://room",
            LOADER: { binding: true },
        });

        expect(process.env.DATABASE_URL).toBe("postgres://room");
        expect(process.env.LOADER).toBeUndefined();
        expect(process.env.STALE_ROOM_ENV).toBeUndefined();
    });
});
