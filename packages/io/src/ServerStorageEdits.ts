import type { MaybePromise } from "@pluv/types";
import type { IODefs } from "./IODefs";
import type { IOStorageEditsEvent } from "./types";

type StorageEditsListener<T extends IODefs> = (event: IOStorageEditsEvent<T>) => MaybePromise<void>;

export type StorageEditsSubscribe<T extends IODefs = IODefs> = {
    /**
     * Subscribe to the same stream as `io.server({ onStorageEdits })`.
     * Call this after the server exists and before `createRoom`.
     * Returns a function that removes this subscriber from rooms created later.
     */
    subscribe: (listener: StorageEditsListener<T>) => () => void;
};

/**
 * Deliver one batch to every subscriber. A throw in one listener does not skip
 * the others. The batch is stored only after every listener returns.
 */
const notifyStorageEdits = async <T extends IODefs>(
    event: IOStorageEditsEvent<T>,
    listeners: readonly (StorageEditsListener<T> | null | undefined)[],
): Promise<void> => {
    const results = await Promise.allSettled(
        listeners.flatMap((listener) =>
            listener ? [Promise.resolve().then(() => listener(event))] : [],
        ),
    );
    const failed = results.find((result) => result.status === "rejected");

    if (failed?.status === "rejected") throw failed.reason;
};

/**
 * Server-level `onStorageEdits` subscribers. The listener from `io.server()`
 * is stored here. More listeners can be added with `subscribe` before
 * `createRoom`.
 */
export class ServerStorageEdits<T extends IODefs = IODefs> implements StorageEditsSubscribe<T> {
    private readonly _onStorageEdits: StorageEditsListener<T> | null;
    private readonly _subscribers = new Set<StorageEditsListener<T>>();
    private _locked = false;

    constructor({ onStorageEdits }: { onStorageEdits?: StorageEditsListener<T> | null }) {
        this._onStorageEdits = onStorageEdits ?? null;
    }

    public subscribe(listener: StorageEditsListener<T>): () => void {
        if (this._locked) {
            throw new Error("Subscribe to storage edits before creating a room");
        }

        this._subscribers.add(listener);

        return () => {
            this._subscribers.delete(listener);
        };
    }

    /** After this, `subscribe` throws. Rooms already created keep their listeners. */
    public lock(): void {
        this._locked = true;
    }

    /**
     * Combined room callback. `undefined` when no listener is set, so the room
     * does not queue edits.
     */
    public roomListener(): StorageEditsListener<T> | undefined {
        const subscribers = [...this._subscribers];

        if (!this._onStorageEdits && subscribers.length === 0) return undefined;

        return (event) => notifyStorageEdits(event, [this._onStorageEdits, ...subscribers]);
    }
}
