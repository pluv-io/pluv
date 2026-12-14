import type { StorageEditRecord, StorageHistoryCursor } from "@pluv/io";
import { AbstractPersistence } from "@pluv/io";
import type { JsonObject } from "@pluv/types";

export class TestPersistence extends AbstractPersistence {
    private readonly _edits = new Map<string, Map<number, StorageEditRecord>>();
    private readonly _histories = new Map<string, StorageHistoryCursor>();
    private readonly _storage = new Map<string, string>();
    private readonly _users = new Map<string, Map<string, JsonObject | null>>();

    public addUser(room: string, connectionId: string, user: JsonObject | null): Promise<void> {
        const users = this._users.get(room) ?? new Map();

        users.set(connectionId, user);
        this._users.set(room, users);

        return Promise.resolve();
    }

    public deleteStorageState(room: string): Promise<void> {
        this._storage.delete(room);

        return Promise.resolve();
    }

    public deleteUser(room: string, connectionId: string): Promise<void> {
        this._users.get(room)?.delete(connectionId);

        return Promise.resolve();
    }

    public deleteUsers(room: string): Promise<void> {
        this._users.delete(room);

        return Promise.resolve();
    }

    public getStorageHistory(room: string): Promise<StorageHistoryCursor | null> {
        return Promise.resolve(this._histories.get(room) ?? null);
    }

    public getStorageState(room: string): Promise<string | null> {
        return Promise.resolve(this._storage.get(room) ?? null);
    }

    public getUser(room: string, connectionId: string): Promise<JsonObject | null> {
        return Promise.resolve(this._users.get(room)?.get(connectionId) ?? null);
    }

    public getUsers(room: string): Promise<Map<string, JsonObject | null>> {
        return Promise.resolve(this._users.get(room) ?? new Map());
    }

    public getUsersSize(room: string): Promise<number> {
        return Promise.resolve(this._users.get(room)?.size ?? 0);
    }

    public initialize(): this {
        return this;
    }

    public setStorageHistory(room: string, cursor: StorageHistoryCursor): Promise<void> {
        this._histories.set(room, { ...cursor });

        return Promise.resolve();
    }

    public setStorageState(room: string, state: string): Promise<void> {
        this._storage.set(room, state);

        return Promise.resolve();
    }

    public async appendStorageEdits(
        room: string,
        cursor: StorageHistoryCursor,
        rows: readonly StorageEditRecord[],
    ): Promise<void> {
        const priorCursor = this._histories.get(room);
        const priorRows = this._edits.get(room);
        const next = new Map(priorRows);

        for (const row of rows) {
            next.set(row.seq, this.readStorageEdit(JSON.stringify(row)));
        }

        this._edits.set(room, next);

        try {
            await this.setStorageHistory(room, cursor);
        } catch (error) {
            const landed = this._histories.get(room);
            const kept = landed?.seq === cursor.seq && landed.baseRecorded === cursor.baseRecorded;

            if (!kept) {
                if (priorCursor) this._histories.set(room, priorCursor);
                else this._histories.delete(room);

                if (priorRows) this._edits.set(room, priorRows);
                else this._edits.delete(room);
            }

            throw error;
        }
    }

    public listStorageEdits(room: string): Promise<StorageEditRecord[]> {
        const rows = [...(this._edits.get(room)?.values() ?? [])].toSorted(
            (left, right) => left.seq - right.seq,
        );

        return Promise.resolve(rows.map((row) => this.readStorageEdit(JSON.stringify(row))));
    }

    public acceptStorageEdits(room: string, seqs: readonly number[]): Promise<void> {
        const rows = this._edits.get(room);

        if (!rows) return Promise.resolve();

        for (const seq of seqs) {
            const row = rows.get(seq);

            if (row) rows.set(seq, { ...row, accepted: true });
        }

        return Promise.resolve();
    }

    public deleteAcceptedStorageEdits(room: string, throughSeq: number): Promise<void> {
        const rows = this._edits.get(room);

        if (!rows) return Promise.resolve();

        for (const [seq, row] of rows) {
            if (row.accepted && seq <= throughSeq) rows.delete(seq);
        }

        if (rows.size === 0) this._edits.delete(room);

        return Promise.resolve();
    }

    public deleteStorageEdits(room: string): Promise<void> {
        this._edits.delete(room);

        return Promise.resolve();
    }
}
