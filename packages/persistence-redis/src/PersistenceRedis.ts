import { AbstractPersistence } from "@pluv/io";
import type { StorageEditRecord, StorageHistoryCursor } from "@pluv/io";
import type { JsonObject } from "@pluv/types";
import type { Cluster, Redis } from "ioredis";
import { partitionByLength } from "./utils";

const DELIMITER = ":::";
const HASH_TAG = "{PluvPersistenceRedis}";

const GET_USERS_CONCURRENCY = 4;

const isStorageHistory = (value: unknown): value is StorageHistoryCursor => {
    if (!value || typeof value !== "object") return false;

    const cursor = value as { baseRecorded?: unknown; seq?: unknown };

    return (
        typeof cursor.seq === "number" &&
        Number.isInteger(cursor.seq) &&
        cursor.seq >= 0 &&
        typeof cursor.baseRecorded === "boolean"
    );
};

const assertTransaction = (result: readonly (readonly [Error | null, unknown])[] | null): void => {
    if (!result) throw new Error("Storage edit write was discarded.");

    for (const [error] of result) {
        if (error) throw error;
    }
};

const readStorageHistory = (data: string): StorageHistoryCursor => {
    let parsed: unknown;

    try {
        parsed = JSON.parse(data);
    } catch (error) {
        throw new Error("Stored storage history is not valid JSON.", { cause: error });
    }

    if (!isStorageHistory(parsed)) {
        throw new Error("Stored storage history has an unexpected shape.");
    }

    return { baseRecorded: parsed.baseRecorded, seq: parsed.seq };
};

export type RedisClient = Cluster | Redis;

export interface PersistenceRedisOptions {
    client: RedisClient;
}

export class PersistenceRedis extends AbstractPersistence {
    private _client: RedisClient;
    private _initialized: Promise<true> | null = null;

    constructor(options: PersistenceRedisOptions) {
        super();

        const { client } = options;

        this._client = client;
        this._initialized = (options as any)._initialized;
    }

    public async addUser(
        room: string,
        connectionId: string,
        user: JsonObject | null,
    ): Promise<void> {
        if (!this._initialized) return;

        await this._initialized;

        await this._client
            .multi()
            .sadd(this._getRoomUsersKey(room), connectionId)
            .set(this._getRoomUsersUserKey(room, connectionId), JSON.stringify(user))
            .exec();
    }

    public async deleteStorageState(room: string): Promise<void> {
        if (!this._initialized) return;

        await this._initialized;

        await this._client.del(this._getRoomStorageKey(room));
    }

    public async deleteUser(room: string, connectionId: string): Promise<void> {
        if (!this._initialized) return;

        await this._initialized;

        const size = await this.getUsersSize(room);

        let multi = this._client
            .multi()
            .srem(this._getRoomUsersKey(room), connectionId)
            .del(this._getRoomUsersUserKey(room, connectionId));

        if (size === 1) {
            multi = multi.del(this._getRoomStorageKey(room)).del(this._getRoomUsersKey(room));
        }

        await multi.exec();
    }

    public async deleteUsers(room: string): Promise<void> {
        if (!this._initialized) return;

        await this._initialized;

        const members = await this._client.smembers(this._getRoomUsersKey(room));

        await members
            .reduce(
                (commands, connectionId) => {
                    return commands.del(this._getRoomUsersUserKey(room, connectionId));
                },
                this._client.multi().del(this._getRoomUsersKey(room)),
            )
            .exec();
    }

    public async getStorageHistory(room: string): Promise<StorageHistoryCursor | null> {
        if (!this._initialized) return null;

        await this._initialized;

        const data = await this._client.get(this._getRoomHistoryKey(room));

        if (!data) return null;

        return readStorageHistory(data);
    }

    public async getStorageState(room: string): Promise<string | null> {
        if (!this._initialized) return null;

        await this._initialized;

        return await this._client.get(this._getRoomStorageKey(room));
    }

    public async setStorageHistory(room: string, cursor: StorageHistoryCursor): Promise<void> {
        if (!this._initialized) return;

        await this._initialized;

        await this._client.set(this._getRoomHistoryKey(room), JSON.stringify(cursor));
    }

    public async setStorageState(room: string, state: string): Promise<void> {
        if (!this._initialized) return;

        await this._initialized;

        await this._client.set(this._getRoomStorageKey(room), state);
    }

    public async appendStorageEdits(
        room: string,
        cursor: StorageHistoryCursor,
        rows: readonly StorageEditRecord[],
    ): Promise<void> {
        if (!this._initialized) return;

        await this._initialized;

        const multi = this._client.multi();

        for (const row of rows) {
            multi.hset(this._getRoomEditsKey(room), String(row.seq), JSON.stringify(row));
        }

        multi.set(this._getRoomHistoryKey(room), JSON.stringify(cursor));

        assertTransaction(await multi.exec());
    }

    public async listStorageEdits(room: string): Promise<StorageEditRecord[]> {
        if (!this._initialized) return [];

        await this._initialized;

        const data = (await this._client.hgetall(this._getRoomEditsKey(room))) ?? {};

        return Object.values(data)
            .map((raw) => this.readStorageEdit(raw))
            .toSorted((left, right) => left.seq - right.seq);
    }

    public async acceptStorageEdits(room: string, seqs: readonly number[]): Promise<void> {
        if (!this._initialized || seqs.length === 0) return;

        await this._initialized;

        const key = this._getRoomEditsKey(room);
        const data = (await this._client.hgetall(key)) ?? {};
        const multi = this._client.multi();
        let writes = 0;

        for (const seq of seqs) {
            const raw = data[String(seq)];

            if (!raw) continue;

            const record = this.readStorageEdit(raw);

            multi.hset(key, String(seq), JSON.stringify({ ...record, accepted: true }));
            writes += 1;
        }

        if (writes === 0) return;

        assertTransaction(await multi.exec());
    }

    public async deleteAcceptedStorageEdits(room: string, throughSeq: number): Promise<void> {
        if (!this._initialized) return;

        await this._initialized;

        const key = this._getRoomEditsKey(room);
        const data = (await this._client.hgetall(key)) ?? {};
        const fields = Object.entries(data)
            .filter(([field, raw]) => {
                const seq = Number(field);

                return seq <= throughSeq && this.readStorageEdit(raw).accepted;
            })
            .map(([field]) => field);

        if (fields.length === 0) return;

        await this._client.hdel(key, ...fields);
    }

    public async deleteStorageEdits(room: string): Promise<void> {
        if (!this._initialized) return;

        await this._initialized;

        await this._client.del(this._getRoomEditsKey(room));
    }

    public async getUser(room: string, connectionId: string): Promise<JsonObject | null> {
        if (!this._initialized) return null;

        await this._initialized;

        const data = await this._client.get(this._getRoomUsersUserKey(room, connectionId));

        return !data ? null : JSON.parse(data);
    }

    public async getUsers(
        room: string,
    ): Promise<Map<[connectionId: string][0], JsonObject | null>> {
        if (!this._initialized) return new Map();

        await this._initialized;

        const members = await this._client.smembers(this._getRoomUsersKey(room));
        const partitions = partitionByLength(members, GET_USERS_CONCURRENCY);

        return await partitions.reduce(async (promise, partition) => {
            const map = await promise;

            const promises = partition.map(async (connectionId) => {
                map.set(connectionId, await this.getUser(room, connectionId));
            });

            await Promise.all(promises);

            return map;
        }, Promise.resolve(new Map<string, JsonObject | null>()));
    }

    public async getUsersSize(room: string): Promise<number> {
        if (!this._initialized) return 0;

        await this._initialized;

        return await this._client.scard(this._getRoomUsersKey(room));
    }

    public initialize(roomContext: {}): typeof this {
        return new PersistenceRedis({
            client: this._client,
            // Spreading avoids an excess property check, so `_initialized` can be handed to the
            // constructor without exposing it on PersistenceRedisOptions.
            // oxlint-disable-next-line unicorn/no-useless-spread
            ...{ _initialized: Promise.resolve(true as const) },
        }) as typeof this;
    }

    private _getClusterKey(key: string): string {
        return `${HASH_TAG}${key}`;
    }

    private _getRoomEditsKey(room: string): string {
        return this._getClusterKey(`room_storage_edits${DELIMITER}${room}`);
    }

    private _getRoomHistoryKey(room: string): string {
        return this._getClusterKey(`room_storage_history${DELIMITER}${room}`);
    }

    private _getRoomStorageKey(room: string): string {
        return this._getClusterKey(`room_storage${DELIMITER}${room}`);
    }

    private _getRoomUsersKey(room: string): string {
        return this._getClusterKey(`room_users${DELIMITER}${room}`);
    }

    private _getRoomUsersUserKey(room: string, connectionId: string): string {
        return this._getClusterKey(`${this._getRoomUsersKey(room)}${DELIMITER}${connectionId}`);
    }
}
