type SqlRow = {
    base_recorded?: number;
    count?: number;
    data?: string;
    room?: string;
    seq?: number;
};

interface SqlResult {
    one(): SqlRow;
    toArray(): SqlRow[];
}

const emptyResult = (): SqlResult => ({
    one: () => {
        throw new Error("No rows");
    },
    toArray: () => [],
});

/**
 * Minimal Durable Object SQL/storage stand-in for `PersistenceCloudflareTransactionalStorage`.
 * Shared across `platform()` calls the way isolate hibernation reuses DO storage.
 */
export const createMockDurableObjectState = (options?: { failHistoryRead?: boolean }): any => {
    const histories = new Map<string, { base_recorded: number; seq: number }>();
    const storage = new Map<string, string>();

    const exec = (query: string, ...binds: unknown[]): SqlResult => {
        if (query.includes("CREATE TABLE")) return emptyResult();

        if (query.includes("SELECT COUNT(*)")) {
            const room = String(binds[0]);

            return {
                one: () => ({ count: storage.has(room) ? 1 : 0 }),
                toArray: () => [{ count: storage.has(room) ? 1 : 0 }],
            };
        }

        if (query.includes("__pluv_storage_history")) {
            if (options?.failHistoryRead && query.includes("SELECT")) {
                throw new Error("history sql failed");
            }

            if (query.includes("INSERT INTO")) {
                histories.set(String(binds[0]), {
                    base_recorded: Number(binds[2]),
                    seq: Number(binds[1]),
                });
            }

            const row = histories.get(String(binds[0]));

            if (!row) return emptyResult();

            return {
                one: () => row,
                toArray: () => [row],
            };
        }

        if (query.includes("INSERT INTO __pluv_storage")) {
            storage.set(String(binds[0]), String(binds[1]));
            return emptyResult();
        }

        if (query.includes("UPDATE") && query.includes("__pluv_storage")) {
            storage.set(String(binds[1]), String(binds[0]));
            return emptyResult();
        }

        if (query.includes("SELECT room, data")) {
            const room = String(binds[0]);
            const data = storage.get(room);

            if (typeof data !== "string") return emptyResult();

            return {
                one: () => ({ room, data }),
                toArray: () => [{ count: 1 }],
            };
        }

        if (query.includes("DELETE FROM __pluv_storage")) {
            storage.delete(String(binds[0]));
            return emptyResult();
        }

        return emptyResult();
    };

    return {
        storage: {
            sql: { exec },
        },
        acceptWebSocket: () => undefined,
        getWebSockets: () => [],
        getWebSocketAutoResponseTimestamp: () => null,
        setWebSocketAutoResponse: () => undefined,
    };
};
