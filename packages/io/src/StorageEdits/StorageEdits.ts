import type { CrdtDocLike, MaybePromise } from "@pluv/types";
import type { AbstractPersistence } from "../AbstractPersistence";
import type { IODefs } from "../IODefs";
import { StorageChangeLog } from "../StorageChangeLog";
import {
    StorageReservations,
    type StorageEditDraftInput,
    type StorageReservation,
} from "../StorageReservations";
import { storageEditRecord, type StorageEditRecord } from "../storageEditRecord";
import type {
    IOStorageEdit,
    IOStorageEditDraft,
    IOStorageEditsEvent,
    IOStorageState,
    StorageHistoryCursor,
} from "../types";
import { StorageEditDown } from "./StorageEditDown";
import { coveredDocumentSeq, coveredSeq, emptyProcedureInputPreview, SeenUpdates } from "./utils";

const emptyCursor = (): StorageHistoryCursor => ({ baseRecorded: false, seq: 0 });

/**
 * Reservations become edits once the document covers them. Each admitted edit
 * is written to the room before the listener runs, and kept until the listener
 * returns and a snapshot that contains it has been stored. The opening base
 * uses that same outbox. A listener throw sends the same `seq` again.
 */
export class StorageEdits<T extends IODefs = IODefs> {
    private _cursor: StorageHistoryCursor = emptyCursor();
    private _paused = false;
    /** Doc notices and queued drafts. `capture` reads history again when this moves. */
    private _revision = 0;
    private _seen = new SeenUpdates();
    private _unsubscribe: (() => void) | null = null;

    private readonly _down: StorageEditDown<T> | null;
    private readonly _getContext: () => Promise<T["context"]>;
    private readonly _getDoc: () => Promise<CrdtDocLike<any, any>>;
    private readonly _isSnapshotCurrent: () => boolean;
    private readonly _log: StorageChangeLog<T>;
    private readonly _onEdits: (event: IOStorageEditsEvent<T>) => MaybePromise<void>;
    private readonly _persistence: AbstractPersistence;
    private readonly _reservations: StorageReservations<T>;
    private readonly _room: string;

    constructor(config: {
        createSidecar: () => CrdtDocLike<any, any>;
        /** When true, each admitted edit also stores a compensating `down` update. */
        down?: boolean;
        getContext: () => Promise<T["context"]>;
        getDoc: () => Promise<CrdtDocLike<any, any>>;
        intervalMs: number;
        isSnapshotCurrent: () => boolean;
        keepAlive: (promise: Promise<unknown>) => void;
        /** Waiting updates are dropped past this many bytes. `0` keeps them all. */
        maxBytes?: number;
        onEdits: (event: IOStorageEditsEvent<T>) => MaybePromise<void>;
        persistence: AbstractPersistence;
        room: string;
    }) {
        this._down = config.down === true ? new StorageEditDown(config.createSidecar) : null;
        this._getContext = config.getContext;
        this._getDoc = config.getDoc;
        this._isSnapshotCurrent = config.isSnapshotCurrent;
        this._onEdits = config.onEdits;
        this._persistence = config.persistence;
        this._room = config.room;
        this._log = new StorageChangeLog({
            ...config,
            onAccepted: (changes) => this._markAccepted(changes),
            prepare: (drafts) => this._stamp(drafts),
        });
        this._reservations = new StorageReservations(config.maxBytes ?? 0);
    }

    public attach(doc: CrdtDocLike<any, any>): void {
        this.detach();
        this._log.reopen();
        this._paused = false;

        this._down?.attach(doc.getEncodedState());

        this._unsubscribe = doc.subscribe((notice) => {
            if (!notice.update) return;

            this._revision += 1;

            if (this._paused) return;

            this.note(doc, notice.update);
        });
    }

    /**
     * Drop waiting reservations. Close uses this before the seal snapshot.
     * Down retry bytes stay on `StorageEditDown`.
     */
    public clearReservations(): void {
        this._reservations.clear();
    }

    public detach(): void {
        this._reservations.clear();
        this._unsubscribe?.();
        this._unsubscribe = null;
        this._down?.detach();
        this._log.detach();
    }

    public flush(): Promise<void> {
        return this._log.flush();
    }

    /**
     * Flush admitted edits, then encode that document. An update during the
     * history read is stamped before the encoding, so the stored bytes have a
     * seq. `null` means a draft still has no `seq`: the caller keeps the
     * previous snapshot. `commit` deletes the accepted rows that encoding
     * covers, and only after those bytes are stored.
     */
    public async capture(doc: CrdtDocLike<any, any>): Promise<{
        commit: () => Promise<void>;
        encoded: string;
    } | null> {
        this._noteAdmitted(doc);
        if (this._down?.waiting()) return null;

        for (;;) {
            // oxlint-disable-next-line eslint/no-await-in-loop
            await this._log.flush();

            if (this._log.hasUnstamped()) return null;

            const revision = this._revision;
            // oxlint-disable-next-line eslint/no-await-in-loop
            const rows = await this._persistence.listStorageEdits(this._room);

            // The room queue is held, so a client write cannot land here. A
            // listener that writes during the list retries this pass.
            if (this._revision !== revision || this._log.hasUnstamped()) continue;

            const through = coveredSeq(rows, doc, true);
            const encoded = doc.getEncodedState();

            return {
                commit: () => this._dropThrough(through),
                encoded,
            };
        }
    }

    /**
     * Flush admitted edits, then encode that document with the edit `seq` it
     * covers. Same withhold rule as `capture`. Does not store a snapshot.
     * Flush can accept rows, and delivery may then drop rows the stored
     * snapshot already covers. An empty outbox uses the in-memory cursor.
     * `open` reloads that cursor from persistence.
     */
    public async readState(doc: CrdtDocLike<any, any>): Promise<IOStorageState | null> {
        this._noteAdmitted(doc);
        if (this._down?.waiting()) return null;

        for (;;) {
            // oxlint-disable-next-line eslint/no-await-in-loop
            await this._log.flush();

            if (this._log.hasUnstamped()) return null;

            const revision = this._revision;
            // oxlint-disable-next-line eslint/no-await-in-loop
            const rows = await this._persistence.listStorageEdits(this._room);

            if (this._revision !== revision || this._log.hasUnstamped()) continue;

            return {
                encodedState: doc.getEncodedState(),
                seq: coveredDocumentSeq(rows, doc, this._cursor.seq),
                stateVector: doc.getStateVector(),
            };
        }
    }

    /**
     * Admit covered reservations and a document notice. When down is on,
     * capture the compensating update before the draft is queued.
     */
    public note(doc: CrdtDocLike<any, any>, notice?: string): void {
        const pending = this._admit(doc, notice);

        // Trim after admission so an apply that is about to land stays
        // reportable. `trim` returns the waiting updates it dropped. When
        // down is on, those bytes stay until they land.
        for (const dropped of this._reservations.trim()) this._down?.leaveOut(dropped);

        if (!this._down) {
            this._pushDrafts(pending.map((edit) => this._draft(edit)));
            return;
        }

        this._recordDown(this._down, doc, pending);
    }

    /**
     * Read stored rows and deliver them before anything new is collected.
     * `loaded` is the room's seeded flag. A fresh document still carries the
     * internal id, so emptiness of that document is not the signal.
     */
    public async open(doc: CrdtDocLike<any, any>, loaded: boolean): Promise<void> {
        // A failed delivery left its batch in memory. The stored rows are the
        // batch for this wake.
        this._log.clearRedelivery();
        this._cursor = (await this._persistence.getStorageHistory(this._room)) ?? emptyCursor();

        const stored = await this._persistence.listStorageEdits(this._room);

        this._seen.remember(stored);
        this._log.dropStored(new Set(stored.map((row) => row.update)));

        if (stored.length > 0) {
            await this._deliver(
                stored.map((row) => storageEditRecord.from<T>(row)),
                doc,
            );
        }

        const replayedBase = stored.some((row) => row.kind === "base");

        if (loaded && !replayedBase) await this._emitBase(doc);

        await this._settleOpen(doc);

        // The snapshot that was kept can be missing edits that were already
        // stamped. Those rows are the parents of the drafts. Apply them in
        // seq order, then the drafts, so the next save contains both. A blob
        // this document cannot decode stays in the outbox, and the room still
        // starts.
        const restored = [
            ...stored.map((row) => row.update),
            ...this._log.unstamped().map((draft) => draft.update),
        ];

        for (const update of restored) {
            if (!update) continue;

            try {
                if (doc.containsUpdate(update)) continue;

                doc.applyEncodedState({ update });
            } catch {
                // The row stays. A later wake sends this same seq again.
            }
        }

        this.attach(doc);
    }

    /** Skip subscription notes while a capture is still collecting its bytes. */
    public pause(paused: boolean): void {
        this._paused = paused;
    }

    public reopen(): void {
        this._reservations.clear();
        this._down?.clear();
        this._log.reopen();
    }

    public reserve(
        doc: CrdtDocLike<any, any>,
        input: {
            input?: IOStorageEditDraft<T>["input"];
            operator: IOStorageEditDraft<T>["operator"];
            procedure: string | null;
            update: string;
            user: IOStorageEditDraft<T>["user"];
        },
    ): void {
        if (!input.update || this._seen.has(input.update)) return;

        // `add` returns an update larger than the document limit. That update
        // is left out of the queue. When down is on, those bytes stay until
        // they land so a later inverse can still apply them.
        const dropped = this._reservations.add({
            input: input.input ?? emptyProcedureInputPreview(),
            operator: input.operator,
            procedure: input.procedure,
            update: input.update,
            user: input.user,
            version: doc.readUpdateVersion(input.update),
        });

        if (dropped) this._down?.leaveOut(dropped);
    }

    private _admit(doc: CrdtDocLike<any, any>, notice?: string): StorageReservation<T>[] {
        const edits = this._takeAdmitted(doc);
        const noticed = this._takeNotice(doc, notice);
        const admitted = [...edits, ...(noticed ? [noticed] : [])];
        const retrying =
            this._down?.takePending(doc, admitted, (update) => this._seen.has(update)) ?? [];

        for (const edit of retrying) this._seen.hold(edit.update);

        return [...admitted, ...retrying];
    }

    private async _append(
        cursor: StorageHistoryCursor,
        records: readonly StorageEditRecord[],
    ): Promise<void> {
        try {
            await this._persistence.appendStorageEdits(this._room, cursor, records);
        } catch (error) {
            try {
                const stored = await this._persistence.listStorageEdits(this._room);
                const landed = stored.filter((row) =>
                    records.some(
                        (record) => record.seq === row.seq && record.update === row.update,
                    ),
                );

                this._seen.remember(landed);
            } catch {
                // Surface the failed append. A later open reads whatever landed.
            }

            throw error;
        }
    }

    private async _deliver(
        changes: readonly IOStorageEdit<T>[],
        doc: CrdtDocLike<any, any>,
    ): Promise<void> {
        if (changes.length === 0) return;

        const context = await this._getContext();

        await this._onEdits({ changes, context, room: this._room });
        await this._markAccepted(changes, doc);
    }

    private _draft(
        edit: StorageEditDraftInput<T> | StorageReservation<T>,
    ): StorageEditDraftInput<T> {
        return {
            input: edit.input,
            operator: edit.operator,
            procedure: edit.procedure,
            update: edit.update,
            user: edit.user,
            version: edit.version,
        };
    }

    private async _dropThrough(through: number): Promise<void> {
        if (through <= 0) return;

        await this._persistence.deleteAcceptedStorageEdits(this._room, through);
        this._seen.forgetThrough(through);
    }

    private async _emitBase(doc: CrdtDocLike<any, any>): Promise<void> {
        // An empty open records nothing. Edits then move `seq`. Once `seq` has
        // moved, a later load is not a new opening base.
        if (this._cursor.baseRecorded || this._cursor.seq !== 0) return;

        // The row and the cursor land before the listener. A throw leaves the
        // row, so the next open sends this same seq and register does not finish.
        const seq = this._cursor.seq + 1;
        const change: IOStorageEdit<T> = {
            kind: "base",
            seq,
            stateVector: doc.getStateVector(),
            update: doc.getEncodedState(),
        };
        const next: StorageHistoryCursor = { baseRecorded: true, seq };
        const record = storageEditRecord.to(change);

        await this._append(next, [record]);
        this._cursor = next;
        this._seen.remember([record]);
        await this._deliver([change], doc);
    }

    private async _markAccepted(
        changes: readonly IOStorageEdit<T>[],
        doc?: CrdtDocLike<any, any>,
    ): Promise<void> {
        if (changes.length === 0) return;

        await this._persistence.acceptStorageEdits(
            this._room,
            changes.map((change) => change.seq),
        );
        this._seen.accept(changes.map((change) => change.seq));

        // A dirty document still has edits the saved snapshot does not. A clean
        // flag means the snapshot loop stopped. An over-size save stops without
        // writing, so delete only when the stored bytes are this document.
        // Open passes its document. Asking the room for one here waits on
        // init, and open is that init.
        if (!this._isSnapshotCurrent()) return;

        const stored = await this._persistence.getStorageState(this._room);

        if (!stored) return;

        const current = doc ?? (await this._getDoc());

        if (current.getEncodedState() !== stored) return;

        const rows = await this._persistence.listStorageEdits(this._room);

        await this._dropThrough(coveredSeq(rows, current, true));
    }

    /**
     * Admit covered updates. A failed down capture leaves those bytes waiting,
     * so this retries `note` once before the snapshot is withheld.
     */
    private _noteAdmitted(doc: CrdtDocLike<any, any>): void {
        this.note(doc);
        if (this._down?.waiting()) this.note(doc);
    }

    private _pushDrafts(drafts: readonly StorageEditDraftInput<T>[]): void {
        if (drafts.length === 0) return;

        this._revision += 1;

        if (!this._log.push(drafts)) {
            for (const edit of drafts) this._seen.release(edit.update);
        }
    }

    private _recordDown(
        down: StorageEditDown<T>,
        doc: CrdtDocLike<any, any>,
        pending: readonly StorageReservation<T>[],
    ): void {
        const drafts = down.record(doc, pending, !this._reservations.waiting());

        if (!drafts) {
            for (const edit of pending) this._seen.release(edit.update);
            return;
        }

        // Left-out bytes can land with no new edit. The second document still
        // applied them.
        if (drafts.length === 0) {
            down.commit();
            return;
        }

        this._revision += 1;

        if (!this._log.push(drafts)) {
            down.rollback();

            for (const edit of pending) this._seen.release(edit.update);
            return;
        }

        down.commit();
    }

    private async _settleOpen(doc: CrdtDocLike<any, any>): Promise<void> {
        const stored = await this._persistence.getStorageState(this._room);

        // The listener may have applied these bytes onto the loaded document.
        // That document is ahead of the stored snapshot, so the rows stay until
        // a save of this encoding succeeds. With no snapshot, an accepted base
        // is deleted on purpose, and nothing marks the document dirty to force
        // a save.
        if (stored && doc.getEncodedState() !== stored) return;

        const rows = await this._persistence.listStorageEdits(this._room);

        await this._dropThrough(coveredSeq(rows, doc, stored !== null));
    }

    private async _stamp(
        drafts: readonly IOStorageEditDraft<T>[],
    ): Promise<readonly IOStorageEdit<T>[]> {
        const queued = new Set<string>();
        const unique = drafts.filter((draft) => {
            if (queued.has(draft.update)) return false;

            queued.add(draft.update);

            return true;
        });

        if (unique.length === 0) return [];

        const start = this._cursor.seq;
        const changes: IOStorageEdit<T>[] = unique.map((draft, index) => ({
            ...draft,
            kind: "edit" as const,
            seq: start + index + 1,
        }));
        const next: StorageHistoryCursor = {
            baseRecorded: this._cursor.baseRecorded,
            seq: start + unique.length,
        };
        const records = changes.map((change) => storageEditRecord.to(change));

        await this._append(next, records);
        this._cursor = next;
        this._seen.remember(records);

        return records.map((record) => storageEditRecord.from<T>(record));
    }

    private _takeAdmitted(doc: CrdtDocLike<any, any>): StorageReservation<T>[] {
        const version = new Map(doc.readStateVersion(doc.getStateVector()));
        const admitted = this._reservations.takeCovered(version, (update) =>
            doc.containsUpdate(update),
        );
        const edits: StorageReservation<T>[] = [];

        for (const edit of admitted) {
            if (this._seen.has(edit.update)) continue;

            this._seen.hold(edit.update);
            edits.push(edit);
        }

        return edits;
    }

    private _takeNotice(doc: CrdtDocLike<any, any>, notice?: string): StorageReservation<T> | null {
        // Record a notice only when the document already contains it and no
        // reservation is holding those bytes. Matching reservation bytes do
        // not take another seq. Reservation paths call `note` with no notice.
        if (
            !notice ||
            this._seen.has(notice) ||
            this._reservations.holds(notice) ||
            this._down?.holds(notice) ||
            !doc.containsUpdate(notice)
        ) {
            return null;
        }

        this._seen.hold(notice);

        return {
            input: emptyProcedureInputPreview(),
            operator: null,
            procedure: null,
            seq: this._down ? this._reservations.nextSeq() : 0,
            update: notice,
            user: null,
            version: doc.readUpdateVersion(notice),
        };
    }
}
