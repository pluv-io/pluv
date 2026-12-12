import type { CrdtDocLike, MaybePromise } from "@pluv/types";
import type { AbstractPersistence } from "./AbstractPersistence";
import { StorageChangeLog } from "./StorageChangeLog";
import { StorageReservations } from "./StorageReservations";
import type { IODefs } from "./IODefs";
import type {
    IOStorageEdit,
    IOStorageEditDraft,
    IOStorageEditsEvent,
    StorageHistoryCursor,
} from "./types";

const emptyCursor = (): StorageHistoryCursor => ({ baseRecorded: false, seq: 0 });

/**
 * Reservations become edits once the document covers them. A write that was
 * never reserved is still reported, with no author, so a replay includes it.
 * The opening base is the loaded document, sent once, before those edits.
 */
export class StorageEdits<T extends IODefs = IODefs> {
    private _cursor: StorageHistoryCursor = emptyCursor();
    private _paused = false;
    private _unsubscribe: (() => void) | null = null;

    private readonly _getContext: () => Promise<T["context"]>;
    private readonly _log: StorageChangeLog<T>;
    private readonly _onEdits: (event: IOStorageEditsEvent<T>) => MaybePromise<void>;
    private readonly _persistence: AbstractPersistence;
    private readonly _reservations: StorageReservations<T>;
    private readonly _room: string;

    constructor(config: {
        getContext: () => Promise<T["context"]>;
        intervalMs: number;
        keepAlive: (promise: Promise<unknown>) => void;
        /** Waiting updates are dropped past this many bytes. `0` keeps them all. */
        maxBytes?: number;
        onEdits: (event: IOStorageEditsEvent<T>) => MaybePromise<void>;
        persistence: AbstractPersistence;
        room: string;
    }) {
        this._getContext = config.getContext;
        this._onEdits = config.onEdits;
        this._persistence = config.persistence;
        this._room = config.room;
        this._log = new StorageChangeLog({
            ...config,
            prepare: (drafts) => this._stamp(drafts),
        });
        this._reservations = new StorageReservations(config.maxBytes ?? 0);
    }

    public attach(doc: CrdtDocLike<any, any>): void {
        this.detach();
        this._log.reopen();
        this._paused = false;
        this._unsubscribe = doc.subscribe((notice) => {
            if (this._paused || !notice.update) return;

            this.note(doc, notice.update);
        });
    }

    public clearReservations(): void {
        this._reservations.clear();
    }

    public detach(): void {
        this._reservations.clear();
        this._unsubscribe?.();
        this._unsubscribe = null;
        this._log.detach();
    }

    public flush(): Promise<void> {
        return this._log.flush();
    }

    public note(doc: CrdtDocLike<any, any>, notice?: string): void {
        const version = new Map(doc.readStateVersion(doc.getStateVector()));
        const admitted = this._reservations.takeCovered(version, (update) =>
            doc.containsUpdate(update),
        );
        const edits: IOStorageEditDraft<T>[] = [...admitted];

        // A pending update is still a reservation. A notice already in the document,
        // and not reserved, is an edit with no author. Skip that notice when a
        // reservation was just admitted. A separate write in this same note is
        // dropped with it. The reserved paths call `note` with no notice.
        if (
            notice &&
            admitted.length === 0 &&
            !this._reservations.holds(notice) &&
            doc.containsUpdate(notice)
        ) {
            edits.push({
                operator: null,
                procedure: null,
                update: notice,
                user: null,
                version: doc.readUpdateVersion(notice),
            });
        }

        this._reservations.trim();
        this._log.push(edits);
    }

    /**
     * Read the room cursor, emit the opening base when a document was loaded
     * before any edit, then start collecting edits. `loaded` is the room's
     * seeded flag. A fresh document still carries the internal id, so
     * emptiness of that document is not the signal. Once `seq` has moved, a
     * later load is not a new opening base.
     */
    public async open(doc: CrdtDocLike<any, any>, loaded: boolean): Promise<void> {
        this._cursor = (await this._persistence.getStorageHistory(this._room)) ?? emptyCursor();
        if (loaded) await this._emitBase(doc);
        this.attach(doc);
    }

    /** Skip subscription notes while a capture is still collecting its bytes. */
    public pause(paused: boolean): void {
        this._paused = paused;
    }

    public reopen(): void {
        this._reservations.clear();
        this._log.reopen();
    }

    public reserve(
        doc: CrdtDocLike<any, any>,
        input: {
            operator: IOStorageEditDraft<T>["operator"];
            procedure: string | null;
            update: string;
            user: IOStorageEditDraft<T>["user"];
        },
    ): void {
        if (!input.update) return;

        this._reservations.add({
            ...input,
            version: doc.readUpdateVersion(input.update),
        });
    }

    private async _emitBase(doc: CrdtDocLike<any, any>): Promise<void> {
        // An empty open records nothing. Edits then move `seq`. Once `seq` has
        // moved, a later load is not a new opening base.
        if (this._cursor.baseRecorded || this._cursor.seq !== 0) return;

        // Deliver the base before storing the cursor. A write that lands and
        // then rejects has already been sent, so the next open skips it. A
        // write that does not land leaves it unrecorded. `open` must not
        // attach in that case, or this life would emit edits and a later wake
        // would send the base after them. A listener throw is logged and leaves
        // the base unrecorded, so the next register sends this seq again.
        const context = await this._getContext();
        const seq = this._cursor.seq + 1;

        try {
            await this._onEdits({
                changes: [
                    {
                        kind: "base",
                        seq,
                        stateVector: doc.getStateVector(),
                        update: doc.getEncodedState(),
                    },
                ],
                context,
                room: this._room,
            });
        } catch (error) {
            console.error(error);
            throw error;
        }

        const next: StorageHistoryCursor = { baseRecorded: true, seq };

        await this._persistence.setStorageHistory(this._room, next);
        this._cursor = next;
    }

    private async _stamp(
        drafts: readonly IOStorageEditDraft<T>[],
    ): Promise<readonly IOStorageEdit<T>[]> {
        const start = this._cursor.seq;
        const next: StorageHistoryCursor = {
            baseRecorded: this._cursor.baseRecorded,
            seq: start + drafts.length,
        };

        await this._persistence.setStorageHistory(this._room, next);
        this._cursor = next;

        return drafts.map((draft, index) => ({
            ...draft,
            kind: "edit" as const,
            seq: start + index + 1,
        }));
    }
}
