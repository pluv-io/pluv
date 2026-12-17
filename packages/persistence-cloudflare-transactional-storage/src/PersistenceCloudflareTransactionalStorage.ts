import { AbstractPersistence } from "@pluv/io";
import type { StorageEditRecord, StorageHistoryCursor } from "@pluv/io";
import type { JsonObject } from "@pluv/types";
import { castNumber, chunk, sql } from "./utils";

const SQLITE_EDITS_TABLE = "__pluv_storage_edits";
const SQLITE_HISTORY_TABLE = "__pluv_storage_history";
const SQLITE_STORAGE_TABLE = "__pluv_storage";
const SQLITE_USER_TABLE = "__pluv_user";

/** One statement accepts at most this many bound parameters. */
const SQLITE_MAX_BOUND_PARAMETERS = 100;
const EDIT_ROW_BINDS = 4;
const EDIT_INSERT_CHUNK = Math.floor(SQLITE_MAX_BOUND_PARAMETERS / EDIT_ROW_BINDS);
const EDIT_ACCEPT_CHUNK = SQLITE_MAX_BOUND_PARAMETERS - 1;

type PersistenceCloudflareTransactionalStorageInit = {
    _initialized?: Promise<true> | null;
    _state?: DurableObjectState | null;
};

export class PersistenceCloudflareTransactionalStorage extends AbstractPersistence {
    private _state: DurableObjectState | null = null;
    private _initialized: Promise<true> | null = null;

    constructor(config: PersistenceCloudflareTransactionalStorageInit = {}) {
        super();

        this._initialized = config._initialized ?? null;
        this._state = config._state ?? null;
    }

    public async addUser(
        room: string,
        connectionId: string,
        user: JsonObject | null,
    ): Promise<void> {
        if (!this._initialized) return;
        if (!this._state) return;

        await this._initialized;

        const result = this._state.storage.sql.exec<{ id: string }>(
            sql`
                SELECT id
                FROM ${SQLITE_USER_TABLE}
                WHERE id = ?;
            `,
            connectionId,
        );

        const existing = !!result.toArray()[0];

        if (existing) return;

        this._state.storage.sql.exec(
            sql`
                INSERT INTO ${SQLITE_USER_TABLE} VALUES (?, ?, ?);
            `,
            connectionId,
            JSON.stringify(user),
            room,
        );
    }

    public async deleteStorageState(room: string): Promise<void> {
        if (!this._initialized) return;
        if (!this._state) return;

        await this._initialized;

        this._state.storage.sql.exec(
            sql`
                DELETE FROM ${SQLITE_STORAGE_TABLE}
                WHERE room = ?;
            `,
            room,
        );
    }

    public async deleteUser(room: string, connectionId: string): Promise<void> {
        if (!this._initialized) return;
        if (!this._state) return;

        await this._initialized;

        this._state.storage.sql.exec(
            sql`
                DELETE FROM ${SQLITE_USER_TABLE}
                WHERE room = ?
                AND id = ?;
            `,
            room,
            connectionId,
        );
    }

    public async deleteUsers(room: string): Promise<void> {
        if (!this._initialized) return;
        if (!this._state) return;

        await this._initialized;

        this._state.storage.sql.exec(
            sql`
                DELETE FROM ${SQLITE_USER_TABLE}
                WHERE room = ?;
            `,
            room,
        );
    }

    public async getStorageHistory(room: string): Promise<StorageHistoryCursor | null> {
        if (!this._initialized) return null;
        if (!this._state) return null;

        await this._initialized;

        const cursor = this._state.storage.sql.exec<{ base_recorded: number; seq: number }>(
            sql`
                SELECT seq, base_recorded
                FROM ${SQLITE_HISTORY_TABLE}
                WHERE room = ?;
            `,
            room,
        );

        const rows = cursor.toArray();
        const row = rows[0];

        if (!row) return null;

        if (rows.length !== 1) {
            throw new Error("Stored storage history query returned more than one row.");
        }

        const seq = castNumber(row.seq);

        if (!Number.isInteger(seq) || seq < 0) {
            throw new Error("Stored storage history has an unexpected shape.");
        }

        return {
            baseRecorded: castNumber(row.base_recorded) !== 0,
            seq,
        };
    }

    public async getStorageState(room: string): Promise<string | null> {
        if (!this._initialized) return null;
        if (!this._state) return null;

        await this._initialized;

        const cursor = this._state.storage.sql.exec<{ room: string; data: string }>(
            sql`
                SELECT room, data
                FROM ${SQLITE_STORAGE_TABLE}
                WHERE room = ?;
            `,
            room,
        );

        try {
            const result = cursor.one();

            return result.data;
        } catch {
            return null;
        }
    }

    public async getUser(room: string, connectionId: string): Promise<JsonObject | null> {
        if (!this._initialized) return null;
        if (!this._state) return null;

        await this._initialized;

        const cursor = this._state.storage.sql.exec<{ id: string; data: string; room: string }>(
            sql`
                SELECT id, data, room
                FROM ${SQLITE_USER_TABLE}
                WHERE room = ?
                AND id = ?;
            `,
            room,
            connectionId,
        );

        try {
            const result = cursor.one();
            const user = JSON.parse(result.data);

            return user;
        } catch {
            return null;
        }
    }

    public async getUsers(
        room: string,
    ): Promise<Map<[connectionId: string][0], JsonObject | null>> {
        if (!this._initialized) return new Map();
        if (!this._state) return new Map();

        await this._initialized;

        const cursor = this._state.storage.sql.exec<{ id: string; data: string; room: string }>(
            sql`
                SELECT id, room, data
                FROM ${SQLITE_USER_TABLE}
                WHERE room = ?;
            `,
            room,
        );

        return cursor.toArray().reduce((map, { id, data }) => {
            try {
                const user = JSON.parse(data) as JsonObject;

                return map.set(id, user);
            } catch {
                return map;
            }
        }, new Map<string, JsonObject | null>());
    }

    public async getUsersSize(room: string): Promise<number> {
        if (!this._initialized) return 0;
        if (!this._state) return 0;

        await this._initialized;

        const cursor = this._state.storage.sql.exec<{ count: number }>(
            sql`
                SELECT COUNT(*) count
                FROM ${SQLITE_USER_TABLE}
                WHERE room = ?;
            `,
            room,
        );

        try {
            const result = cursor.one();

            return castNumber(result.count);
        } catch {
            return 0;
        }
    }

    public initialize(roomContext: { state: DurableObjectState }): typeof this {
        const { state } = roomContext;

        const initialized = (async () => {
            state.storage.sql.exec(sql`
                CREATE TABLE IF NOT EXISTS ${SQLITE_EDITS_TABLE}(
                    room TEXT NOT NULL,
                    seq INTEGER NOT NULL,
                    accepted INTEGER NOT NULL,
                    data TEXT NOT NULL,
                    PRIMARY KEY (room, seq)
                );
                CREATE TABLE IF NOT EXISTS ${SQLITE_HISTORY_TABLE}(
                    room TEXT PRIMARY KEY,
                    seq INTEGER NOT NULL,
                    base_recorded INTEGER NOT NULL
                );
                CREATE TABLE IF NOT EXISTS ${SQLITE_STORAGE_TABLE}(
                    room TEXT PRIMARY KEY,
                    data TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS ${SQLITE_USER_TABLE}(
                    id   TEXT PRIMARY KEY,
                    data TEXT NOT NULL,
                    room TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS ${SQLITE_USER_TABLE}_room ON ${SQLITE_USER_TABLE}(room);
            `);

            return true as const;
        })();

        return new PersistenceCloudflareTransactionalStorage({
            _initialized: initialized,
            _state: state,
        }) as typeof this;
    }

    public async appendStorageEdits(
        room: string,
        cursor: StorageHistoryCursor,
        rows: readonly StorageEditRecord[],
    ): Promise<void> {
        if (!this._initialized) return;
        if (!this._state) return;

        await this._initialized;

        const state = this._state;

        this._transaction(() => {
            for (const batch of chunk(rows, EDIT_INSERT_CHUNK)) {
                const values = batch.map(() => "(?, ?, ?, ?)").join(", ");
                const binds = batch.flatMap((row) => [
                    room,
                    row.seq,
                    row.accepted ? 1 : 0,
                    JSON.stringify(row),
                ]);

                state.storage.sql.exec(
                    sql`
                        INSERT INTO ${SQLITE_EDITS_TABLE}(room, seq, accepted, data)
                        VALUES ${values}
                        ON CONFLICT(room, seq) DO UPDATE SET
                            data = CASE WHEN accepted = 1 THEN data ELSE excluded.data END,
                            accepted = CASE WHEN accepted = 1 THEN accepted ELSE excluded.accepted END;
                    `,
                    ...binds,
                );
            }

            state.storage.sql.exec(
                sql`
                    INSERT INTO ${SQLITE_HISTORY_TABLE}(room, seq, base_recorded) VALUES (?, ?, ?)
                    ON CONFLICT(room) DO UPDATE SET
                        seq = excluded.seq,
                        base_recorded = excluded.base_recorded;
                `,
                room,
                cursor.seq,
                cursor.baseRecorded ? 1 : 0,
            );
        });
    }

    public async listStorageEdits(room: string): Promise<StorageEditRecord[]> {
        if (!this._initialized) return [];
        if (!this._state) return [];

        await this._initialized;

        const cursor = this._state.storage.sql.exec<{
            accepted: number;
            data: string;
            seq: number;
        }>(
            sql`
                SELECT seq, accepted, data
                FROM ${SQLITE_EDITS_TABLE}
                WHERE room = ?
                ORDER BY seq ASC;
            `,
            room,
        );

        return cursor.toArray().map((row) => {
            const record = this.readStorageEdit(row.data);

            record.accepted = castNumber(row.accepted) !== 0;

            return record;
        });
    }

    public async acceptStorageEdits(room: string, seqs: readonly number[]): Promise<void> {
        if (!this._initialized || seqs.length === 0) return;
        if (!this._state) return;

        await this._initialized;

        const state = this._state;

        this._transaction(() => {
            for (const batch of chunk(seqs, EDIT_ACCEPT_CHUNK)) {
                const marks = batch.map(() => "?").join(", ");

                state.storage.sql.exec(
                    sql`
                        UPDATE ${SQLITE_EDITS_TABLE}
                        SET accepted = 1,
                            data = json_set(data, '$.accepted', json('true'))
                        WHERE room = ? AND seq IN (${marks});
                    `,
                    room,
                    ...batch,
                );
            }
        });
    }

    public async deleteAcceptedStorageEdits(room: string, throughSeq: number): Promise<void> {
        if (!this._initialized) return;
        if (!this._state) return;

        await this._initialized;

        this._state.storage.sql.exec(
            sql`
                DELETE FROM ${SQLITE_EDITS_TABLE}
                WHERE room = ? AND accepted = 1 AND seq <= ?;
            `,
            room,
            throughSeq,
        );
    }

    public async deleteStorageEdits(room: string): Promise<void> {
        if (!this._initialized) return;
        if (!this._state) return;

        await this._initialized;

        this._state.storage.sql.exec(
            sql`
                DELETE FROM ${SQLITE_EDITS_TABLE}
                WHERE room = ?;
            `,
            room,
        );
    }

    public async setStorageHistory(room: string, cursor: StorageHistoryCursor): Promise<void> {
        if (!this._initialized) return;
        if (!this._state) return;

        await this._initialized;

        this._state.storage.sql.exec(
            sql`
                INSERT INTO ${SQLITE_HISTORY_TABLE}(room, seq, base_recorded) VALUES (?, ?, ?)
                ON CONFLICT(room) DO UPDATE SET
                    seq = excluded.seq,
                    base_recorded = excluded.base_recorded;
            `,
            room,
            cursor.seq,
            cursor.baseRecorded ? 1 : 0,
        );
    }

    public async setStorageState(room: string, state: string): Promise<void> {
        if (!this._initialized) return;
        if (!this._state) return;

        await this._initialized;

        this._state.storage.sql.exec(
            sql`
                INSERT INTO ${SQLITE_STORAGE_TABLE}(room, data) VALUES (?, ?)
                ON CONFLICT(room) DO UPDATE SET data = excluded.data;
            `,
            room,
            state,
        );
    }

    private _transaction(run: () => void): void {
        const storage = this._state?.storage as {
            transactionSync?: (fn: () => void) => void;
        };

        if (typeof storage?.transactionSync !== "function") {
            throw new Error("Durable Object storage has no transactionSync.");
        }

        storage.transactionSync(run);
    }
}
