import { AbstractPersistence } from "@pluv/io";
import type { StorageEditRecord, StorageHistoryCursor } from "@pluv/io";
import { PersistenceCloudflareTransactionalStorage } from "@pluv/persistence-cloudflare-transactional-storage";
import type { JsonObject } from "@pluv/types";
import { eq } from "drizzle-orm";
import { createNeonDb, isPlatformDatabaseRoom, readDatabaseUrl, rooms } from "../../../db/neon";

/**
 * Keeps session rows and the edit outbox in the facet's SQLite. Rooms under
 * `platform-db-` keep the document in Neon. A resolved document write has
 * stored those bytes there.
 */
export class NeonRoomPersistence extends AbstractPersistence {
    #sqlite: PersistenceCloudflareTransactionalStorage | null = null;
    #url: string | null = null;

    public initialize(roomContext: any): this {
        const sqlite = new PersistenceCloudflareTransactionalStorage().initialize(roomContext);
        const next = new NeonRoomPersistence();

        next.#sqlite = sqlite;
        next.#url = readDatabaseUrl(roomContext?.env);

        return next as this;
    }

    public addUser(room: string, connectionId: string, user: JsonObject | null): Promise<void> {
        return this.#users().addUser(room, connectionId, user);
    }

    public deleteStorageState(room: string): Promise<void> {
        if (this.#usesNeon(room)) return this.#deleteNeon(room);

        return this.#users().deleteStorageState(room);
    }

    public deleteUser(room: string, connectionId: string): Promise<void> {
        return this.#users().deleteUser(room, connectionId);
    }

    public deleteUsers(room: string): Promise<void> {
        return this.#users().deleteUsers(room);
    }

    public getStorageHistory(room: string): Promise<StorageHistoryCursor | null> {
        return this.#users().getStorageHistory(room);
    }

    public getStorageState(room: string): Promise<string | null> {
        if (this.#usesNeon(room)) return this.#readNeon(room);

        return this.#users().getStorageState(room);
    }

    public getUser(room: string, connectionId: string): Promise<JsonObject | null> {
        return this.#users().getUser(room, connectionId);
    }

    public getUsers(room: string): Promise<Map<string, JsonObject | null>> {
        return this.#users().getUsers(room);
    }

    public getUsersSize(room: string): Promise<number> {
        return this.#users().getUsersSize(room);
    }

    public setStorageHistory(room: string, cursor: StorageHistoryCursor): Promise<void> {
        return this.#users().setStorageHistory(room, cursor);
    }

    public appendStorageEdits(
        room: string,
        cursor: StorageHistoryCursor,
        rows: readonly StorageEditRecord[],
    ): Promise<void> {
        return this.#users().appendStorageEdits(room, cursor, rows);
    }

    public listStorageEdits(room: string): Promise<StorageEditRecord[]> {
        return this.#users().listStorageEdits(room);
    }

    public acceptStorageEdits(room: string, seqs: readonly number[]): Promise<void> {
        return this.#users().acceptStorageEdits(room, seqs);
    }

    public deleteAcceptedStorageEdits(room: string, throughSeq: number): Promise<void> {
        return this.#users().deleteAcceptedStorageEdits(room, throughSeq);
    }

    public deleteStorageEdits(room: string): Promise<void> {
        return this.#users().deleteStorageEdits(room);
    }

    public setStorageState(room: string, state: string): Promise<void> {
        if (this.#usesNeon(room)) return this.#writeNeon(room, state);

        return this.#users().setStorageState(room, state);
    }

    #database() {
        const url = this.#url;

        if (!url) throw new Error("Neon room persistence has no database URL.");

        return createNeonDb(url);
    }

    async #readNeon(room: string): Promise<string | null> {
        const row = await this.#database()
            .select()
            .from(rooms)
            .where(eq(rooms.name, room))
            .then((found) => found[0]);

        return row?.storage ?? null;
    }

    #writeNeon(room: string, storage: string): Promise<void> {
        return this.#database()
            .insert(rooms)
            .values({ name: room, storage })
            .onConflictDoUpdate({ target: rooms.name, set: { storage } })
            .then(() => undefined);
    }

    #deleteNeon(room: string): Promise<void> {
        return this.#database()
            .delete(rooms)
            .where(eq(rooms.name, room))
            .then(() => undefined);
    }

    #users(): PersistenceCloudflareTransactionalStorage {
        const sqlite = this.#sqlite;

        if (!sqlite) throw new Error("Neon room persistence is not initialized.");

        return sqlite;
    }

    #usesNeon(room: string): boolean {
        return !!this.#url && isPlatformDatabaseRoom(room);
    }
}
