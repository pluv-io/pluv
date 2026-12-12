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

    it("fails a history read when the query fails", async () => {
        const persistence = new PersistenceCloudflareTransactionalStorage().initialize({
            state: createMockDurableObjectState({ failHistoryRead: true }),
        });

        await expect(persistence.getStorageHistory(ROOM_ID)).rejects.toThrow("history sql failed");
    });
});
