import type { CrdtDocLike, JsonObject } from "@pluv/types";
import { describe, expect, it, vi } from "vitest";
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
        applyEncodedState: () => doc(contained),
        captureDown: (update: string) => `down:${update}`,
        containsUpdate: (update: string) => contained.includes(update),
        destroy: () => undefined,
        encodeDiff: () => "",
        getEncodedState: () => "",
        getStateVector: () => "",
        readStateVersion: () => [["peer", 2]],
        readUpdateVersion: () => [["peer", 1]],
    }) as unknown as CrdtDocLike<any, any>;

const editsFor = (onUpdates: (updates: string[]) => void) => {
    const edits = new StorageEdits({
        createSidecar: () => doc([]),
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

    it("retries a notice after down capture throws", async () => {
        const batches: string[][] = [];
        const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
        let failDown = true;
        const captureDown = () => {
            if (failDown) throw new Error("down failed");

            return "down:notice";
        };
        const edits = new StorageEdits({
            down: true,
            createSidecar: () => downDoc([], captureDown),
            getContext: async () => ({}),
            getDoc: async () => downDoc(["notice"], captureDown),
            intervalMs: 60_000,
            isSnapshotCurrent: () => false,
            keepAlive: () => undefined,
            onEdits: (event) => {
                batches.push(event.changes.map((change) => change.update));
            },
            persistence: new NotePersistence(),
            room: "storage-edits-note-retry",
        });
        const loaded = downDoc(["notice"], captureDown);

        edits.note(loaded, "notice");
        await edits.flush();

        expect(batches).toEqual([]);
        await expect(edits.capture(loaded)).resolves.toBeNull();

        failDown = false;
        edits.note(loaded);
        await edits.flush();

        expect(batches).toEqual([["notice"]]);
        edits.detach();
        errors.mockRestore();
    });

    it("keeps a failed down retry after reservations are cleared", async () => {
        const batches: string[][] = [];
        const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
        let failDown = true;
        const captureDown = () => {
            if (failDown) throw new Error("down failed");

            return "down:notice";
        };
        const edits = new StorageEdits({
            down: true,
            createSidecar: () => downDoc([], captureDown),
            getContext: async () => ({}),
            getDoc: async () => downDoc(["notice"], captureDown),
            intervalMs: 60_000,
            isSnapshotCurrent: () => false,
            keepAlive: () => undefined,
            onEdits: (event) => {
                batches.push(event.changes.map((change) => change.update));
            },
            persistence: new NotePersistence(),
            room: "storage-edits-note-close-retry",
        });
        const loaded = downDoc(["notice"], captureDown);

        edits.note(loaded, "notice");
        edits.clearReservations();
        await expect(edits.capture(loaded)).resolves.toBeNull();

        failDown = false;
        await expect(edits.capture(loaded)).resolves.toEqual(
            expect.objectContaining({ encoded: "notice" }),
        );
        await edits.flush();

        expect(batches).toEqual([["notice"]]);
        edits.detach();
        errors.mockRestore();
    });

    it("keeps landed left-out bytes for a down retry after reservations are cleared", async () => {
        const batches: string[][] = [];
        const sidecarBeforeDown: string[][] = [];
        const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
        let failDown = true;
        const leftOut = "left-out-update";
        const captureDown = (update: string, contained: readonly string[]) => {
            sidecarBeforeDown.push([...contained]);
            if (failDown) throw new Error("down failed");

            return `down:${update}`;
        };
        const edits = new StorageEdits({
            down: true,
            createSidecar: () => downDoc([], captureDown),
            getContext: async () => ({}),
            getDoc: async () => downDoc([leftOut, "notice"], captureDown),
            intervalMs: 60_000,
            isSnapshotCurrent: () => false,
            keepAlive: () => undefined,
            maxBytes: 8,
            onEdits: (event) => {
                batches.push(event.changes.map((change) => change.update));
            },
            persistence: new NotePersistence(),
            room: "storage-edits-note-left-out-retry",
        });
        const loaded = downDoc([leftOut, "notice"], captureDown);

        edits.reserve(loaded, {
            operator: null,
            procedure: "addMessage",
            update: leftOut,
            user: null,
        });
        edits.note(loaded, "notice");
        edits.clearReservations();

        failDown = false;
        sidecarBeforeDown.length = 0;
        await expect(edits.capture(loaded)).resolves.toEqual(
            expect.objectContaining({ encoded: `${leftOut},notice` }),
        );
        await edits.flush();

        expect(sidecarBeforeDown).toEqual([[leftOut]]);
        expect(batches).toEqual([["notice"]]);
        edits.detach();
        errors.mockRestore();
    });
});

const downDoc = (
    contained: readonly string[],
    captureDown: (update: string, contained: readonly string[]) => string = (update) =>
        `down:${update}`,
): CrdtDocLike<any, any> => {
    const state = { contained: [...contained] };
    const self = {
        applyEncodedState: ({ update }: { update?: string | null }) => {
            if (update && !state.contained.includes(update)) state.contained.push(update);

            return self;
        },
        captureDown: (update: string) => captureDown(update, state.contained),
        containsUpdate: (update: string) => state.contained.includes(update),
        destroy: () => undefined,
        encodeDiff: () => "",
        getEncodedState: () => state.contained.join(","),
        getStateVector: () => "",
        hasPending: () => false,
        readStateVersion: () => [["peer", 2]],
        readUpdateVersion: () => [["peer", 1]],
    };

    return self as unknown as CrdtDocLike<any, any>;
};
