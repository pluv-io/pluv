import type { StorageEditRecord } from "../../storageEditRecord";

/**
 * Bytes queued for a `seq`, and bytes whose row is still stored. Forgetting a
 * seq drops those bytes when that row is deleted.
 */
export class SeenUpdates {
    private _accepted = new Set<number>();
    private _known = new Set<string>();
    private _pending = new Set<string>();
    private _updateBySeq = new Map<number, string>();

    public has(update: string): boolean {
        return this._known.has(update) || this._pending.has(update);
    }

    /** The bytes are queued. A copy before the row is written does not take a seq. */
    public hold(update: string): void {
        this._pending.add(update);
    }

    /** The queued bytes were not stamped. A later copy can take a seq. */
    public release(update: string): void {
        this._pending.delete(update);
    }

    public accept(seqs: readonly number[]): void {
        for (const seq of seqs) this._accepted.add(seq);
    }

    public remember(records: readonly StorageEditRecord[]): void {
        for (const record of records) {
            this._pending.delete(record.update);
            this._known.add(record.update);
            this._updateBySeq.set(record.seq, record.update);

            if (record.accepted) this._accepted.add(record.seq);
        }
    }

    public forgetThrough(through: number): void {
        for (const seq of this._accepted) {
            if (seq > through) continue;

            const update = this._updateBySeq.get(seq);

            if (update) this._known.delete(update);

            this._updateBySeq.delete(seq);
            this._accepted.delete(seq);
        }
    }
}
