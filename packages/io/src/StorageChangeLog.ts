import type { MaybePromise } from "@pluv/types";
import { ArmedWait } from "./utils";
import type { IODefs } from "./IODefs";
import type { IOStorageEdit, IOStorageEditDraft, IOStorageEditsEvent } from "./types";

/**
 * Ordered document edits for a storage-edits subscriber. The first edit starts the wait.
 * Edits during that wait join the same list. A room with no listener does not
 * construct this. A listener throw keeps the stamped rows and sends that same
 * `seq` again. A failed stamp puts those drafts back and still sends a batch
 * that was already stamped. This flush still resolves. The stored snapshot
 * stays put while a draft here has no `seq`.
 */
export class StorageChangeLog<T extends IODefs = IODefs> {
    private _changes: IOStorageEditDraft<T>[] = [];
    private _closed = false;
    private _queue: Promise<void> = Promise.resolve();
    private _redelivery: IOStorageEdit<T>[] = [];

    private readonly _getContext: () => Promise<T["context"]>;
    private readonly _onAccepted: (changes: readonly IOStorageEdit<T>[]) => Promise<void>;
    private readonly _onEdits: (event: IOStorageEditsEvent<T>) => MaybePromise<void>;
    private readonly _prepare: (
        drafts: readonly IOStorageEditDraft<T>[],
    ) => Promise<readonly IOStorageEdit<T>[]>;
    private readonly _room: string;
    private readonly _wait: ArmedWait;

    constructor(config: {
        getContext: () => Promise<T["context"]>;
        intervalMs: number;
        keepAlive: (promise: Promise<unknown>) => void;
        onAccepted: (changes: readonly IOStorageEdit<T>[]) => Promise<void>;
        onEdits: (event: IOStorageEditsEvent<T>) => MaybePromise<void>;
        prepare: (drafts: readonly IOStorageEditDraft<T>[]) => Promise<readonly IOStorageEdit<T>[]>;
        room: string;
    }) {
        this._getContext = config.getContext;
        this._onAccepted = config.onAccepted;
        this._onEdits = config.onEdits;
        this._prepare = config.prepare;
        this._room = config.room;
        this._wait = new ArmedWait(config.intervalMs, config.keepAlive);
    }

    public push(changes: readonly IOStorageEditDraft<T>[]): boolean {
        if (this._closed || changes.length === 0) return false;

        this._changes.push(...changes);
        this._arm();

        return true;
    }

    public detach(): void {
        this._closed = true;
        this._wait.clear();
    }

    /**
     * Persist every waiting edit, then deliver. A listener throw retries that
     * `seq`. A failed stamp retries too. A batch already stamped is delivered
     * before this promise resolves.
     */
    public flush(): Promise<void> {
        const run = this._queue.then(() => this._flush());

        this._queue = run.then(
            () => undefined,
            () => undefined,
        );

        return run;
    }

    /** Drafts whose history write has not landed. The stored snapshot must not include them. */
    public hasUnstamped(): boolean {
        return this._changes.length > 0;
    }

    /** Those drafts, in the order they were produced. */
    public unstamped(): readonly IOStorageEditDraft<T>[] {
        return this._changes;
    }

    /** `open` delivers the stored rows. This copy must not send them again. */
    public clearRedelivery(): void {
        this._redelivery = [];
    }

    /**
     * Those bytes are already stored. Dropping the drafts keeps the seen mark.
     * The cursor reloaded by `open` is already past them, so leaving them here
     * would assign the next `seq` to the same change.
     */
    public dropStored(updates: ReadonlySet<string>): void {
        if (updates.size === 0) return;

        this._changes = this._changes.filter((draft) => !updates.has(draft.update));
    }

    public reopen(): void {
        this._closed = false;
        this._wait.clear();

        // A failed stamp left these drafts here. Clearing them would keep the
        // seen mark and the bytes would never take a seq.
        if (this._changes.length > 0) this._arm();
    }

    private _arm(): void {
        if (this._closed) return;

        this._wait.arm(() => this.flush().catch(() => undefined));
    }

    /** `false` when a stamp failed. Those drafts are queued again. */
    private async _persistChanges(): Promise<boolean> {
        while (this._changes.length > 0) {
            const changes = this._changes;

            this._changes = [];

            try {
                // oxlint-disable-next-line eslint/no-await-in-loop
                const persisted = await this._prepare(changes);

                this._redelivery.push(...persisted);
            } catch (error) {
                console.error(error);
                this._requeue(changes);

                return false;
            }
        }

        return true;
    }

    private async _deliverRedelivery(): Promise<boolean> {
        if (this._redelivery.length === 0) return true;

        const changes = this._redelivery.slice();

        try {
            const context = await this._getContext();

            await this._onEdits({ changes, context, room: this._room });
            await this._onAccepted(changes);
            this._redelivery = [];

            return true;
        } catch (error) {
            console.error(error);

            return false;
        }
    }

    private async _flush(): Promise<void> {
        this._wait.clear();

        const stamped = await this._persistChanges();

        // The new stamp failed. Send the batch that already has a seq, then
        // stop. Those drafts are back on the log, so the snapshot is not stored.
        if (!stamped) {
            await this._deliverRedelivery();

            return;
        }

        if (this._redelivery.length === 0) return;

        const delivered = await this._deliverRedelivery();

        // A write during that delivery stays unstamped, including when the
        // listener throws. Delivering it here would call the listener again.
        // The snapshot is withheld until the next flush.
        if (!delivered) {
            this._arm();

            return;
        }

        // A write during that delivery stays unstamped. Delivering it here would
        // call the listener again. The snapshot is withheld until the next flush.
        if (this._changes.length === 0) return;

        this._arm();
    }

    private _requeue(changes: readonly IOStorageEditDraft<T>[]): void {
        if (changes.length === 0) return;

        this._changes = [...changes, ...this._changes];
        this._arm();
    }
}
