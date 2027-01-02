import type { MaybePromise } from "@pluv/types";
import type { IODefs } from "./IODefs";
import type { IOStorageEditsEvent } from "./types";

type StorageEditsListener<T extends IODefs> = (event: IOStorageEditsEvent<T>) => MaybePromise<void>;

export type StorageEditsSubscribeOptions = {
    /** Include a compensating `down` update on each new edit. */
    down?: boolean;
};

export type StorageEditsSubscribe<T extends IODefs = IODefs> = {
    /**
     * Subscribe to storage edits. Call this after the server exists and before
     * `createRoom`. One subscriber can be attached at a time. Pass `{ down: true }`
     * to include a compensating update on each admitted edit.
     * Returns a function that removes this subscriber from rooms created later.
     */
    subscribe: (
        listener: StorageEditsListener<T>,
        options?: StorageEditsSubscribeOptions,
    ) => () => void;
};

/**
 * The server's storage-edit subscriber. Attach before `createRoom`.
 */
export class ServerStorageEdits<T extends IODefs = IODefs> implements StorageEditsSubscribe<T> {
    private _down = false;
    private _listener: StorageEditsListener<T> | null = null;
    private _locked = false;

    public subscribe(
        listener: StorageEditsListener<T>,
        options?: StorageEditsSubscribeOptions,
    ): () => void {
        if (this._locked) {
            throw new Error("Subscribe to storage edits before creating a room");
        }

        if (this._listener) {
            throw new Error("Storage edits already have a subscriber");
        }

        this._listener = listener;
        this._down = options?.down === true;

        return () => {
            if (this._listener !== listener) return;

            this._listener = null;
            this._down = false;
        };
    }

    /** After this, `subscribe` throws. Rooms already created keep their listener. */
    public lock(): void {
        this._locked = true;
    }

    /**
     * Handoff for a room created after subscribe. `undefined` when no
     * subscriber is set, so the room does not queue edits.
     */
    public room(): { down: boolean; listener: StorageEditsListener<T> } | undefined {
        if (!this._listener) return undefined;

        return { down: this._down, listener: this._listener };
    }
}
