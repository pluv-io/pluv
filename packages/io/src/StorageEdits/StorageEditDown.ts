import type { CrdtDocLike } from "@pluv/types";
import type { IODefs } from "../IODefs";
import {
    orderLanded,
    type StorageEditDraftInput,
    type StorageReservation,
} from "../StorageReservations";
import type { IOStorageEditDraft } from "../types";

/** Bytes the reservation queue dropped. Kept until they land, so a later inverse can still apply them. */
export type StorageLeftOut = {
    seq: number;
    update: string;
    version: StorageEditDraftInput["version"];
};

type StorageDownEdit<T extends IODefs> = StorageReservation<T> & {
    kind: "edit";
};

type StorageDownLeftOut = StorageLeftOut & {
    kind: "leftOut";
};

type StorageDownArrived<T extends IODefs> = StorageDownEdit<T> | StorageDownLeftOut;

type StorageDownUndo<T extends IODefs> = {
    before: string;
    landed: StorageLeftOut[];
    pending: StorageReservation<T>[];
};

/**
 * Captures the compensating `down` update for each admitted storage edit.
 * A second document stays at the state before those edits, so each inverse
 * is taken from the document as it was. Bytes the reservation queue dropped
 * stay here until they land, so that second document can still apply them.
 * If capture fails, those edits wait here until the next `note` tries again.
 */
export class StorageEditDown<T extends IODefs = IODefs> {
    private _leftOut: StorageLeftOut[] = [];
    private _pending: StorageReservation<T>[] = [];
    private _sidecar: CrdtDocLike<any, any> | null = null;
    private _undo: StorageDownUndo<T> | null = null;

    constructor(private readonly _createSidecar: () => CrdtDocLike<any, any>) {}

    /** Seed the sidecar from the loaded document. */
    public attach(encoded: string): void {
        this.detach();
        this._seed(encoded);
    }

    /** Drop left-out bytes, pending retries, and any undo snapshot. The sidecar stays. */
    public clear(): void {
        this._leftOut = [];
        this._pending = [];
        this._undo = null;
    }

    /** Drop the undo snapshot after the captured drafts have been queued. */
    public commit(): void {
        this._undo = null;
    }

    /** Clear held bytes and destroy the sidecar. */
    public detach(): void {
        this.clear();
        this._sidecar?.destroy();
        this._sidecar = null;
    }

    /** True when these bytes were left out of the reservation queue. */
    public holds(update: string): boolean {
        return this._leftOut.some((item) => item.update === update);
    }

    /** Keep bytes the reservation queue dropped, until they land in the document. */
    public leaveOut(item: StorageLeftOut): void {
        if (this._leftOut.some((left) => left.update === item.update)) return;

        this._leftOut.push(item);
    }

    /**
     * Capture `down` for each pending edit, then apply arrived bytes to the
     * sidecar. `catchUp` copies any remaining live-document changes onto the
     * sidecar when no reservation is still waiting. On failure the sidecar is
     * restored and those edits wait for the next `note`. `null` means that
     * hold. A successful record keeps an undo snapshot until `commit` or
     * `rollback`.
     */
    public record(
        doc: CrdtDocLike<any, any>,
        pending: readonly StorageReservation<T>[],
        catchUp: boolean,
    ): IOStorageEditDraft<T>[] | null {
        const landed = this._takeLanded((update) => doc.containsUpdate(update));
        const arrived = orderLanded<StorageDownArrived<T>>([
            ...pending.map((edit) => ({ kind: "edit" as const, ...edit })),
            ...landed.map((item) => ({ kind: "leftOut" as const, ...item })),
        ]);
        const before = this._encoded();

        try {
            const downs = this._advanceArrived(arrived);
            const drafts = this._buildEditDrafts(arrived, downs);

            if (catchUp) this._catchUpSidecar(doc);

            this._undo = { before, landed, pending: [...pending] };

            return drafts;
        } catch (error) {
            console.error(error);
            this._restore(before, pending, landed);

            return null;
        }
    }

    /** Put the sidecar back after a captured batch failed to queue. */
    public rollback(): void {
        if (!this._undo) return;

        this._restore(this._undo.before, this._undo.pending, this._undo.landed);
        this._undo = null;
    }

    /**
     * Retry edits whose `down` capture failed. Skip bytes already seen or
     * already in this admission.
     */
    public takePending(
        doc: CrdtDocLike<any, any>,
        admitted: readonly StorageReservation<T>[],
        seen: (update: string) => boolean,
    ): StorageReservation<T>[] {
        const retrying: StorageReservation<T>[] = [];
        const pending = this._pending;

        this._pending = [];

        for (const item of pending) {
            if (seen(item.update)) continue;
            if (admitted.some((edit) => edit.update === item.update)) continue;
            if (!doc.containsUpdate(item.update)) continue;

            retrying.push(item);
        }

        return retrying;
    }

    /** True while a failed capture still has edits to retry. */
    public waiting(): boolean {
        return this._pending.length > 0;
    }

    /** Capture `down` in document order, then apply every arrived update. */
    private _advanceArrived(arrived: readonly StorageDownArrived<T>[]): Map<string, string> {
        const sidecar = this._sidecar ?? this._seed("");
        const walk = this._documentOrder(sidecar, arrived);
        const downs = new Map<string, string>();

        for (const item of walk) {
            if (item.kind === "edit") downs.set(item.update, sidecar.captureDown(item.update));

            sidecar.applyEncodedState({ update: item.update });
        }

        return downs;
    }

    private _buildEditDrafts(
        arrived: readonly StorageDownArrived<T>[],
        downs: ReadonlyMap<string, string>,
    ): IOStorageEditDraft<T>[] {
        const drafts: IOStorageEditDraft<T>[] = [];

        for (const item of arrived) {
            if (item.kind !== "edit") continue;

            const down = downs.get(item.update);

            if (typeof down !== "string") {
                throw new Error("Could not capture a compensating storage update.");
            }

            drafts.push({
                down,
                input: item.input,
                operator: item.operator,
                procedure: item.procedure,
                update: item.update,
                user: item.user,
                version: item.version,
            });
        }

        return drafts;
    }

    /**
     * After a batch with no waiting reservation, copy any live-document
     * changes the sidecar is still missing.
     */
    private _catchUpSidecar(doc: CrdtDocLike<any, any>): void {
        const sidecar = this._sidecar ?? this._seed("");
        const missing = doc.encodeDiff(sidecar.getStateVector());

        if (missing) sidecar.applyEncodedState({ update: missing });
    }

    private _copyEncoded(encoded: string): CrdtDocLike<any, any> {
        const probe = this._createSidecar();

        if (encoded) probe.applyEncodedState({ update: encoded });

        return probe;
    }

    private _copySidecar(sidecar: CrdtDocLike<any, any>): CrdtDocLike<any, any> {
        return this._copyEncoded(sidecar.getEncodedState());
    }

    /** Order updates so each one can apply to the sidecar as it is then. */
    private _documentOrder<TItem extends { update: string }>(
        sidecar: CrdtDocLike<any, any>,
        items: readonly TItem[],
    ): TItem[] {
        if (items.length <= 1) {
            const only = items[0];

            if (only && !this._integrates(sidecar, only.update)) {
                throw new Error("Could not capture a compensating storage update.");
            }

            return [...items];
        }

        const remaining = [...items];
        const ordered: TItem[] = [];
        const state = { probe: this._copySidecar(sidecar) };

        try {
            while (remaining.length > 0) {
                const index = remaining.findIndex((item) => this._tryIntegrate(state, item.update));
                const next = index === -1 ? undefined : remaining.splice(index, 1)[0];

                if (!next) {
                    throw new Error("Could not capture a compensating storage update.");
                }

                ordered.push(next);
            }

            return ordered;
        } finally {
            state.probe.destroy();
        }
    }

    private _encoded(): string {
        return (this._sidecar ?? this._seed("")).getEncodedState();
    }

    private _hold(edits: readonly StorageReservation<T>[]): void {
        this._pending = [...edits];
    }

    private _integrates(doc: CrdtDocLike<any, any>, update: string): boolean {
        const probe = this._copySidecar(doc);

        try {
            probe.applyEncodedState({ update });

            return !probe.hasPending() && probe.containsUpdate(update);
        } catch {
            return false;
        } finally {
            probe.destroy();
        }
    }

    private _restore(
        before: string,
        pending: readonly StorageReservation<T>[],
        landed: readonly StorageLeftOut[],
    ): void {
        this._seed(before);
        this._hold(pending);
        this._restoreLeftOut(landed);
    }

    private _restoreLeftOut(items: readonly StorageLeftOut[]): void {
        for (const item of items) this.leaveOut(item);
    }

    private _seed(encoded: string): CrdtDocLike<any, any> {
        this._sidecar?.destroy();
        this._sidecar = this._createSidecar();

        if (encoded) this._sidecar.applyEncodedState({ update: encoded });

        return this._sidecar;
    }

    /** Move left-out bytes that the document now contains into this batch. */
    private _takeLanded(contained: (update: string) => boolean): StorageLeftOut[] {
        const landed: StorageLeftOut[] = [];
        const waiting: StorageLeftOut[] = [];

        for (const item of this._leftOut) {
            if (contained(item.update)) landed.push(item);
            else waiting.push(item);
        }

        this._leftOut = waiting;

        return landed;
    }

    private _tryIntegrate(state: { probe: CrdtDocLike<any, any> }, update: string): boolean {
        const before = state.probe.getEncodedState();

        try {
            state.probe.applyEncodedState({ update });

            if (!state.probe.hasPending() && state.probe.containsUpdate(update)) return true;
        } catch {
            // Put the probe back and try the next update.
        }

        state.probe.destroy();
        state.probe = this._copyEncoded(before);

        return false;
    }
}
