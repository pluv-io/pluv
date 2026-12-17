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
    const edits = new Map<string, Map<number, { accepted: number; data: string }>>();
    const histories = new Map<string, { base_recorded: number; seq: number }>();
    const storage = new Map<string, string>();

    const exec = (query: string, ...binds: unknown[]): SqlResult => {
        if (query.includes("CREATE TABLE")) return emptyResult();

        if (query.includes("__pluv_storage_edits")) {
            const room = String(binds[0]);

            if (query.includes("INSERT INTO")) {
                const keepAccepted = query.includes("WHEN accepted = 1");

                for (let index = 0; index < binds.length; index += 4) {
                    const rowRoom = String(binds[index]);
                    const bucket = edits.get(rowRoom) ?? new Map();
                    const seq = Number(binds[index + 1]);
                    const existing = bucket.get(seq);

                    if (!(keepAccepted && existing?.accepted === 1)) {
                        bucket.set(seq, {
                            accepted: Number(binds[index + 2]),
                            data: String(binds[index + 3]),
                        });
                    }

                    edits.set(rowRoom, bucket);
                }

                return emptyResult();
            }

            if (query.includes("UPDATE")) {
                const bucket = edits.get(room);
                const stampJson = query.includes("json_set");

                for (const seq of binds.slice(1)) {
                    const row = bucket?.get(Number(seq));

                    if (!row) continue;

                    row.accepted = 1;

                    if (!stampJson) continue;

                    const record = JSON.parse(row.data) as { accepted?: boolean };

                    record.accepted = true;
                    row.data = JSON.stringify(record);
                }

                return emptyResult();
            }

            if (query.includes("DELETE") && query.includes("accepted")) {
                const through = Number(binds[1]);
                const bucket = edits.get(room);

                if (bucket) {
                    for (const [seq, row] of bucket) {
                        if (row.accepted === 1 && seq <= through) bucket.delete(seq);
                    }
                }

                return emptyResult();
            }

            if (query.includes("DELETE")) {
                edits.delete(room);

                return emptyResult();
            }

            const rows = [...(edits.get(room)?.entries() ?? [])]
                .toSorted((left, right) => left[0] - right[0])
                .map(([seq, row]) => ({ accepted: row.accepted, data: row.data, seq }));

            return {
                one: () => {
                    const row = rows[0];

                    if (!row) throw new Error("No rows");

                    return row;
                },
                toArray: () => rows,
            };
        }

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
            transactionSync: (fn: () => void) => {
                fn();
            },
        },
        acceptWebSocket: () => undefined,
        getWebSockets: () => [],
        getWebSocketAutoResponseTimestamp: () => null,
        setWebSocketAutoResponse: () => undefined,
    };
};
