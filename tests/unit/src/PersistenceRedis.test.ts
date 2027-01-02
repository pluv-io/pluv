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

    it("keeps edit rows with the history cursor until they are deleted", async () => {
        const strings = new Map<string, string>();
        const hashes = new Map<string, Map<string, string>>();
        const client = {
            del: (key: string) => {
                strings.delete(key);
                hashes.delete(key);

                return Promise.resolve(1);
            },
            get: (key: string) => Promise.resolve(strings.get(key) ?? null),
            hdel: (key: string, ...fields: string[]) => {
                const hash = hashes.get(key);

                for (const field of fields) hash?.delete(field);

                return Promise.resolve(fields.length);
            },
            hgetall: (key: string) => Promise.resolve(Object.fromEntries(hashes.get(key) ?? [])),
            hset: (key: string, field: string, value: string) => {
                const hash = hashes.get(key) ?? new Map<string, string>();

                hash.set(field, value);
                hashes.set(key, hash);

                return Promise.resolve(1);
            },
            multi: () => {
                const ops: (() => Promise<unknown>)[] = [];
                const chain = {
                    exec: () => Promise.all(ops.map((op) => op())).then(() => []),
                    hset: (key: string, field: string, value: string) => {
                        ops.push(() => client.hset(key, field, value));

                        return chain;
                    },
                    set: (key: string, value: string) => {
                        ops.push(() => client.set(key, value));

                        return chain;
                    },
                };

                return chain;
            },
            set: (key: string, value: string) => {
                strings.set(key, value);

                return Promise.resolve("OK");
            },
        } as unknown as RedisClient;
        const persistence = open(client);
        const cursor = { baseRecorded: true, seq: 1 };
        const row = {
            accepted: false,
            down: "",
            input: { isTooLarge: false, isTruncated: false, omittedKeys: [], value: null },
            kind: "base" as const,
            operator: null,
            procedure: null,
            seq: 1,
            stateVector: "vector",
            update: "document",
            user: null,
            version: [] as const,
        };

        await persistence.appendStorageEdits(ROOM_ID, cursor, [row]);

        await expect(persistence.getStorageHistory(ROOM_ID)).resolves.toEqual(cursor);
        await expect(persistence.listStorageEdits(ROOM_ID)).resolves.toEqual([row]);

        await persistence.acceptStorageEdits(ROOM_ID, [1]);
        await expect(persistence.listStorageEdits(ROOM_ID)).resolves.toEqual([
            { ...row, accepted: true },
        ]);

        await persistence.deleteAcceptedStorageEdits(ROOM_ID, 1);
        await expect(persistence.listStorageEdits(ROOM_ID)).resolves.toEqual([]);
        await expect(persistence.getStorageHistory(ROOM_ID)).resolves.toEqual(cursor);
    });

    it("rejects an edit write when a transaction command fails", async () => {
        const failure = new Error("WRONGTYPE");
        const chain = {
            exec: () => Promise.resolve([[failure, null]]),
            hset: () => chain,
            set: () => chain,
        };
        const row = {
            accepted: false,
            down: "back",
            input: { isTooLarge: false, isTruncated: false, omittedKeys: [], value: null },
            kind: "edit" as const,
            operator: null,
            procedure: null,
            seq: 1,
            stateVector: null,
            update: "one",
            user: null,
            version: [] as const,
        };
        const client = {
            hgetall: () => Promise.resolve({ "1": JSON.stringify(row) }),
            multi: () => chain,
        } as unknown as RedisClient;
        const persistence = open(client);
        const cursor = { baseRecorded: false, seq: 1 };

        await expect(persistence.appendStorageEdits(ROOM_ID, cursor, [row])).rejects.toThrow(
            "WRONGTYPE",
        );
        await expect(persistence.acceptStorageEdits(ROOM_ID, [1])).rejects.toThrow("WRONGTYPE");
    });

    it("reads an old edit row that has no procedure input preview", async () => {
        const client = {
            hgetall: () =>
                Promise.resolve({
                    "1": JSON.stringify({
                        accepted: false,
                        down: "back",
                        kind: "edit",
                        operator: null,
                        procedure: "addMessage",
                        seq: 1,
                        stateVector: null,
                        update: "one",
                        user: null,
                        version: [],
                    }),
                }),
        } as unknown as RedisClient;
        const persistence = open(client);

        await expect(persistence.listStorageEdits(ROOM_ID)).resolves.toEqual([
            {
                accepted: false,
                down: "back",
                input: { isTooLarge: false, isTruncated: false, omittedKeys: [], value: null },
                kind: "edit",
                operator: null,
                procedure: "addMessage",
                seq: 1,
                stateVector: null,
                update: "one",
                user: null,
                version: [],
            },
        ]);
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
