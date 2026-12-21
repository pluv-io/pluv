import { fromUint8Array, toUint8Array } from "js-base64";
import type { ImportStatus } from "loro-crdt";
import { decodeImportBlobMeta, LoroDoc, VersionVector } from "loro-crdt";
import type { LoroEncodedStateMode } from "./LoroSchema";
import { PendingSpans } from "./PendingSpans";

type ImportMeta = {
    mode: string;
    partialEndVersionVector: VersionVector;
    partialStartVersionVector: VersionVector;
};

/**
 * Persistence encoding, catch-up, and import rules for a Loro document.
 * A shallow snapshot drops history before the current frontiers, so a peer
 * behind that start needs a snapshot, and an update that depends on the
 * trimmed history is skipped.
 */
export class LoroSync {
    private readonly _pending = new PendingSpans();

    public get hasPending(): boolean {
        return this._pending.isPending;
    }

    public clearPending(): void {
        this._pending.clear();
    }

    public encode(doc: LoroDoc, mode: LoroEncodedStateMode): string {
        if (mode === "shallow-snapshot") {
            return fromUint8Array(
                doc.export({
                    frontiers: doc.oplogFrontiers(),
                    mode: "shallow-snapshot",
                }),
            );
        }

        return fromUint8Array(doc.export({ mode: "snapshot" }));
    }

    public diff(doc: LoroDoc, stateVector: string, encodedState: string): string {
        // A shallow doc cannot export the trimmed history. Peers behind that
        // start need a snapshot they can import, including an empty peer.
        if (this.needsSnapshot(doc, stateVector)) return encodedState;

        if (!stateVector) return fromUint8Array(doc.export({ mode: "update" }));

        const from = VersionVector.decode(toUint8Array(stateVector));

        try {
            return fromUint8Array(doc.export({ mode: "update", from }));
        } finally {
            from.free();
        }
    }

    public needsSnapshot(doc: LoroDoc, stateVector: string): boolean {
        if (!doc.isShallow()) return false;
        if (!stateVector) return true;

        const from = VersionVector.decode(toUint8Array(stateVector));
        const since = doc.shallowSinceVV();

        try {
            const have = new Map<string, number>();

            for (const [peer, counter] of from.toJSON()) {
                have.set(peer, counter);
            }

            for (const [peer, counter] of since.toJSON()) {
                if ((have.get(peer) ?? 0) < counter) return true;
            }

            return false;
        } finally {
            from.free();
            since.free();
        }
    }

    public shouldImportOneByOne(doc: LoroDoc, count: number): boolean {
        // A shallow doc can park a trimmed update as pending instead of throwing.
        // Import one by one so that stale update is skipped and a later update still lands.
        return count === 1 || doc.isShallow();
    }

    public importUpdate(doc: LoroDoc, update: Uint8Array): boolean {
        const meta = decodeImportBlobMeta(update, false);

        try {
            const status = this._import(() => doc.import(update));

            if (status) this._pending.record(status);

            return this._missedSnapshot(doc, meta);
        } finally {
            this._freeMeta(meta);
        }
    }

    public importBatch(doc: LoroDoc, updates: readonly Uint8Array[]): boolean {
        const status = this._import(() => doc.importBatch([...updates]));

        if (!status) return false;

        this._pending.record(status);

        return true;
    }

    public snapshotToReplace(doc: LoroDoc, updates: readonly Uint8Array[]): Uint8Array | null {
        let snapshot: Uint8Array | null = null;

        for (const update of updates) {
            const meta = decodeImportBlobMeta(update, false);

            try {
                if (this._missedSnapshot(doc, meta)) snapshot = update;
            } finally {
                this._freeMeta(meta);
            }
        }

        return snapshot;
    }

    public recordImport(doc: LoroDoc, update: Uint8Array): void {
        this._pending.record(doc.import(update));
    }

    private _import(run: () => ImportStatus): ImportStatus | null {
        try {
            return run();
        } catch (error) {
            // Loro rejects updates whose dependencies were trimmed from a shallow
            // doc. Join can see those bytes from a stale IndexedDB backlog.
            if (String(error).includes("shallow history")) return null;

            throw error;
        }
    }

    private _missedSnapshot(doc: LoroDoc, meta: ImportMeta): boolean {
        const snapshot = meta.mode === "snapshot" || meta.mode === "shallow-snapshot";

        // An older local doc cannot merge a later shallow snapshot. Replace it
        // so join and IndexedDB reload still reach the current document.
        return snapshot && !this._containsVersion(doc, meta.partialEndVersionVector);
    }

    private _containsVersion(doc: LoroDoc, version: VersionVector): boolean {
        const have = new Map<string, number>();
        const current = doc.oplogVersion();

        try {
            for (const [peer, counter] of current.toJSON()) {
                have.set(peer, counter);
            }

            for (const [peer, counter] of version.toJSON()) {
                if ((have.get(peer) ?? 0) < counter) return false;
            }

            return true;
        } finally {
            current.free();
        }
    }

    private _freeMeta(meta: ImportMeta): void {
        meta.partialStartVersionVector.free();
        meta.partialEndVersionVector.free();
    }
}
