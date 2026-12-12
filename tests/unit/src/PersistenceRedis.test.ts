import type { RedisClient } from "@pluv/persistence-redis";
import { PersistenceRedis } from "@pluv/persistence-redis";
import { describe, expect, it } from "vitest";

const ROOM_ID = "home-page";

const memoryClient = () => {
    const store = new Map<string, string>();
    const client = {
        get: (key: string) => Promise.resolve(store.get(key) ?? null),
        set: (key: string, value: string) => {
            store.set(key, value);

            return Promise.resolve("OK");
        },
    } as RedisClient;

    return { client, store };
};

const open = (client: RedisClient) => new PersistenceRedis({ client }).initialize({});

describe("PersistenceRedis", () => {
    it("keeps the history cursor on the initialized client", async () => {
        const { client } = memoryClient();
        const cursor = { baseRecorded: true, seq: 4 };
        const persistence = open(client);

        await persistence.setStorageHistory(ROOM_ID, cursor);

        await expect(persistence.getStorageHistory(ROOM_ID)).resolves.toEqual(cursor);
        await expect(persistence.getStorageHistory("other-room")).resolves.toBeNull();
    });

    it("fails a history read when the stored value is not a cursor", async () => {
        const { client, store } = memoryClient();
        const persistence = open(client);

        await persistence.setStorageHistory(ROOM_ID, { baseRecorded: true, seq: 4 });

        const key = [...store.keys()][0];

        if (!key) throw new Error("Missing history key");

        store.set(key, "{");
        await expect(persistence.getStorageHistory(ROOM_ID)).rejects.toThrow(
            "Stored storage history is not valid JSON.",
        );

        store.set(key, JSON.stringify({ seq: "4", baseRecorded: true }));
        await expect(persistence.getStorageHistory(ROOM_ID)).rejects.toThrow(
            "Stored storage history has an unexpected shape.",
        );
        expect(store.get(key)).toBe(JSON.stringify({ seq: "4", baseRecorded: true }));
    });
});
