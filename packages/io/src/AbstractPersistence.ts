import type { JsonObject } from "@pluv/types";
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
}
