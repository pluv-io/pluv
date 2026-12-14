import type { JsonObject } from "@pluv/types";
import { storageEditRecord, type StorageEditRecord } from "./storageEditRecord";
import type { StorageHistoryCursor } from "./types";

export abstract class AbstractPersistence {
    public abstract addUser(
        room: string,
        connectionId: string,
        user: JsonObject | null,
    ): Promise<void>;

    /**
     * Deletes the stored document only. The history cursor stays, so `seq` keeps
     * increasing if this room id is opened again.
     */
    public abstract deleteStorageState(room: string): Promise<void>;

    public abstract deleteUser(room: string, connectionId: string): Promise<void>;

    public abstract deleteUsers(room: string): Promise<void>;

    public abstract getStorageHistory(room: string): Promise<StorageHistoryCursor | null>;

    public abstract getStorageState(room: string): Promise<string | null>;

    public abstract getUser(room: string, connectionId: string): Promise<JsonObject | null>;

    public abstract getUsers(
        room: string,
    ): Promise<Map<[connectionId: string][0], JsonObject | null>>;

    public abstract getUsersSize(room: string): Promise<number>;

    public abstract initialize(roomContext: any): typeof this;

    public abstract setStorageHistory(room: string, cursor: StorageHistoryCursor): Promise<void>;

    public abstract setStorageState(room: string, state: string): Promise<void>;

    /**
     * Commits `rows` and the history cursor together. One lands only when the
     * other does. A repeated `(room, seq)` with the same `update` must succeed.
     * A row stays until the listener has accepted it and a snapshot that
     * contains that change has been stored.
     */
    public abstract appendStorageEdits(
        room: string,
        cursor: StorageHistoryCursor,
        rows: readonly StorageEditRecord[],
    ): Promise<void>;

    /** Rows still waiting, in `seq` order. */
    public abstract listStorageEdits(room: string): Promise<StorageEditRecord[]>;

    /** Marks rows accepted. Does not delete them. */
    public abstract acceptStorageEdits(room: string, seqs: readonly number[]): Promise<void>;

    /** Deletes accepted rows with `seq` less than or equal to `throughSeq`. */
    public abstract deleteAcceptedStorageEdits(room: string, throughSeq: number): Promise<void>;

    /** Deletes the room's edit outbox. The document and the history cursor stay. */
    public abstract deleteStorageEdits(room: string): Promise<void>;

    /** One stored outbox row. Throws when the JSON is not that shape. */
    protected readStorageEdit(data: string): StorageEditRecord {
        return storageEditRecord.read(data);
    }
}
