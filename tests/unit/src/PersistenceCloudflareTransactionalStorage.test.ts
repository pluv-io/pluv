import { PersistenceCloudflareTransactionalStorage } from "@pluv/persistence-cloudflare-transactional-storage";
import { describe, expect, it } from "vitest";
import { createMockDurableObjectState } from "./__utils__";

const ROOM_ID = "home-page";
const LATEST_SNAPSHOT = "snapshot-after-second-edit";

describe("PersistenceCloudflareTransactionalStorage", () => {
    it("writes and reads on the instance returned by initialize", async () => {
        const persistence = new PersistenceCloudflareTransactionalStorage().initialize({
            state: createMockDurableObjectState(),
        });

        await persistence.setStorageState(ROOM_ID, LATEST_SNAPSHOT);

        await expect(persistence.getStorageState(ROOM_ID)).resolves.toBe(LATEST_SNAPSHOT);
    });

    it("keeps writes across a new initialize with the same Durable Object state", async () => {
        const state = createMockDurableObjectState();

        await new PersistenceCloudflareTransactionalStorage()
            .initialize({ state })
            .setStorageState(ROOM_ID, LATEST_SNAPSHOT);

        const revived = new PersistenceCloudflareTransactionalStorage().initialize({ state });

        await expect(revived.getStorageState(ROOM_ID)).resolves.toBe(LATEST_SNAPSHOT);
    });

    it("keeps the history cursor across a new initialize with the same Durable Object state", async () => {
        const state = createMockDurableObjectState();
        const cursor = { baseRecorded: true, seq: 4 };

        await new PersistenceCloudflareTransactionalStorage()
            .initialize({ state })
            .setStorageHistory(ROOM_ID, cursor);

        const revived = new PersistenceCloudflareTransactionalStorage().initialize({ state });

        await expect(revived.getStorageHistory(ROOM_ID)).resolves.toEqual(cursor);
    });

    it("treats a missing history row as no cursor", async () => {
        const persistence = new PersistenceCloudflareTransactionalStorage().initialize({
            state: createMockDurableObjectState(),
        });

        await expect(persistence.getStorageHistory(ROOM_ID)).resolves.toBeNull();
    });

    it("keeps edit rows until they are accepted and then deleted through a seq", async () => {
        const state = createMockDurableObjectState();
        const persistence = new PersistenceCloudflareTransactionalStorage().initialize({ state });
        const cursor = { baseRecorded: false, seq: 2 };
        const first = {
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
        const second = { ...first, seq: 2, update: "two" };

        await persistence.appendStorageEdits(ROOM_ID, cursor, [first, second]);

        await expect(persistence.getStorageHistory(ROOM_ID)).resolves.toEqual(cursor);
        await expect(persistence.listStorageEdits(ROOM_ID)).resolves.toEqual([first, second]);

        await persistence.acceptStorageEdits(ROOM_ID, [1]);

        const stored = state.storage.sql
            .exec("SELECT data FROM __pluv_storage_edits WHERE room = ?", ROOM_ID)
            .toArray()
            .map(
                (row: { data?: string }) =>
                    JSON.parse(String(row.data)) as { accepted: boolean; seq: number },
            );

        expect(stored.find((row: { seq: number }) => row.seq === 1)?.accepted).toBe(true);
        expect(stored.find((row: { seq: number }) => row.seq === 2)?.accepted).toBe(false);

        await persistence.deleteAcceptedStorageEdits(ROOM_ID, 1);

        const revived = new PersistenceCloudflareTransactionalStorage().initialize({ state });

        await expect(revived.listStorageEdits(ROOM_ID)).resolves.toEqual([second]);
        await revived.deleteStorageEdits(ROOM_ID);
        await expect(revived.listStorageEdits(ROOM_ID)).resolves.toEqual([]);
        await expect(revived.getStorageHistory(ROOM_ID)).resolves.toEqual(cursor);
    });

    it("keeps an accepted edit when the same seq is appended again", async () => {
        const persistence = new PersistenceCloudflareTransactionalStorage().initialize({
            state: createMockDurableObjectState(),
        });
        const cursor = { baseRecorded: false, seq: 1 };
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

        await persistence.appendStorageEdits(ROOM_ID, cursor, [row]);
        await persistence.appendStorageEdits(ROOM_ID, cursor, [{ ...row, update: "replaced" }]);
        await expect(persistence.listStorageEdits(ROOM_ID)).resolves.toEqual([
            { ...row, update: "replaced" },
        ]);

        await persistence.acceptStorageEdits(ROOM_ID, [1]);
        await persistence.appendStorageEdits(ROOM_ID, cursor, [
            { ...row, accepted: false, update: "after-accept" },
        ]);

        await expect(persistence.listStorageEdits(ROOM_ID)).resolves.toEqual([
            { ...row, accepted: true, update: "replaced" },
        ]);
    });

    it("writes and accepts more edit rows than one statement can bind", async () => {
        const persistence = new PersistenceCloudflareTransactionalStorage().initialize({
            state: createMockDurableObjectState(),
        });
        const rows = Array.from({ length: 100 }, (_, index) => ({
            accepted: false,
            down: "back",
            input: { isTooLarge: false, isTruncated: false, omittedKeys: [], value: null },
            kind: "edit" as const,
            operator: null,
            procedure: null,
            seq: index + 1,
            stateVector: null,
            update: `update-${index + 1}`,
            user: null,
            version: [] as const,
        }));

        await persistence.appendStorageEdits(ROOM_ID, { baseRecorded: false, seq: 100 }, rows);
        await expect(persistence.listStorageEdits(ROOM_ID)).resolves.toEqual(rows);

        await persistence.acceptStorageEdits(
            ROOM_ID,
            rows.map((row) => row.seq),
        );
        await expect(persistence.listStorageEdits(ROOM_ID)).resolves.toEqual(
            rows.map((row) => {
                row.accepted = true;

                return row;
            }),
        );
    });

    it("rejects an edit write when storage has no transactionSync", async () => {
        const state = createMockDurableObjectState();

        delete (state.storage as { transactionSync?: unknown }).transactionSync;

        const persistence = new PersistenceCloudflareTransactionalStorage().initialize({ state });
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

        await expect(
            persistence.appendStorageEdits(ROOM_ID, { baseRecorded: false, seq: 1 }, [row]),
        ).rejects.toThrow("Durable Object storage has no transactionSync.");
        await expect(persistence.listStorageEdits(ROOM_ID)).resolves.toEqual([]);
    });

    it("fails a history read when the query fails", async () => {
        const persistence = new PersistenceCloudflareTransactionalStorage().initialize({
            state: createMockDurableObjectState({ failHistoryRead: true }),
        });

        await expect(persistence.getStorageHistory(ROOM_ID)).rejects.toThrow("history sql failed");
    });
});
