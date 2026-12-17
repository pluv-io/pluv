import type { CrdtDocLike, JsonObject } from "@pluv/types";
import { describe, expect, it } from "vitest";
import { AbstractPersistence } from "../../../packages/io/src/AbstractPersistence";
import { StorageEdits } from "../../../packages/io/src/StorageEdits/StorageEdits";
import type { StorageEditRecord } from "../../../packages/io/src/storageEditRecord";
import type { StorageHistoryCursor } from "../../../packages/io/src/types";

/** `note` only stamps and accepts. The other persistence methods are unused. */
class NotePersistence extends AbstractPersistence {
    public acceptStorageEdits(): Promise<void> {
        return Promise.resolve();
    }

    public addUser(): Promise<void> {
        return Promise.resolve();
    }

    public appendStorageEdits(): Promise<void> {
        return Promise.resolve();
    }

    public deleteAcceptedStorageEdits(): Promise<void> {
        return Promise.resolve();
    }

    public deleteStorageEdits(): Promise<void> {
        return Promise.resolve();
    }

    public deleteStorageState(): Promise<void> {
        return Promise.resolve();
    }

    public deleteUser(): Promise<void> {
        return Promise.resolve();
    }

    public deleteUsers(): Promise<void> {
        return Promise.resolve();
    }

    public getStorageHistory(): Promise<StorageHistoryCursor | null> {
        return Promise.resolve(null);
    }

    public getStorageState(): Promise<string | null> {
        return Promise.resolve(null);
    }

    public getUser(): Promise<JsonObject | null> {
        return Promise.resolve(null);
    }

    public getUsers(): Promise<Map<string, JsonObject | null>> {
        return Promise.resolve(new Map());
    }

    public getUsersSize(): Promise<number> {
        return Promise.resolve(0);
    }

    public initialize(): this {
        return this;
    }

    public listStorageEdits(): Promise<StorageEditRecord[]> {
        return Promise.resolve([]);
    }

    public setStorageHistory(): Promise<void> {
        return Promise.resolve();
    }

    public setStorageState(): Promise<void> {
        return Promise.resolve();
    }
}

const doc = (contained: readonly string[]): CrdtDocLike<any, any> =>
    ({
        containsUpdate: (update: string) => contained.includes(update),
        getStateVector: () => "",
        readStateVersion: () => [["peer", 2]],
        readUpdateVersion: () => [["peer", 1]],
    }) as unknown as CrdtDocLike<any, any>;

const editsFor = (onUpdates: (updates: string[]) => void) => {
    const edits = new StorageEdits({
        getContext: async () => ({}),
        getDoc: async () => doc([]),
        intervalMs: 60_000,
        isSnapshotCurrent: () => false,
        keepAlive: () => undefined,
        onEdits: (event) => {
            onUpdates(event.changes.map((change) => change.update));
        },
        persistence: new NotePersistence(),
        room: "storage-edits-note",
    });

    return edits;
};

describe("StorageEdits note", () => {
    it("records a different update that arrives with an admitted reservation", async () => {
        const batches: string[][] = [];
        const edits = editsFor((updates) => {
            batches.push(updates);
        });
        const loaded = doc(["reserved", "other"]);

        edits.reserve(loaded, {
            operator: null,
            procedure: "addMessage",
            update: "reserved",
            user: null,
        });
        edits.note(loaded, "other");

        await edits.flush();

        expect(batches).toEqual([["reserved", "other"]]);

        edits.detach();
    });

    it("does not record the admitted reservation a second time", async () => {
        const batches: string[][] = [];
        const edits = editsFor((updates) => {
            batches.push(updates);
        });
        const loaded = doc(["reserved"]);

        edits.reserve(loaded, {
            operator: null,
            procedure: "addMessage",
            update: "reserved",
            user: null,
        });
        edits.note(loaded, "reserved");

        await edits.flush();

        expect(batches).toEqual([["reserved"]]);

        edits.detach();
    });
});
