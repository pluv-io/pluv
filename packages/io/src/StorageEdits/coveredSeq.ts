import type { CrdtDocLike } from "@pluv/types";
import type { StorageEditRecord } from "../storageEditRecord";

/**
 * `true` when `doc` already has `update`. `null` when `doc` cannot decode it.
 * Callers keep that row. Later edits are still sent, and they stay stored,
 * because the delete stops there.
 */
export const containedUpdate = (doc: CrdtDocLike<any, any>, update: string): boolean | null => {
    try {
        return doc.containsUpdate(update);
    } catch {
        return null;
    }
};

/**
 * How far a stored snapshot can delete. Walk in `seq` order. Stop at the first
 * row the listener has not accepted, and at the first edit the snapshot does
 * not contain. A blob this document cannot decode stops the walk the same way.
 * Later edits are still sent, and they stay stored, including one the snapshot
 * already contains, because the delete stops at that row. An edit the document
 * never contains is sent again for the life of the room id. An accepted base
 * is the loaded document, so it does not need that check.
 */
export const coveredSeq = (
    rows: readonly StorageEditRecord[],
    doc: CrdtDocLike<any, any>,
    coverEdits: boolean,
): number => {
    let through = 0;

    for (const row of rows) {
        if (!row.accepted) break;

        if (row.kind === "edit" && (!coverEdits || containedUpdate(doc, row.update) !== true)) {
            break;
        }

        through = row.seq;
    }

    return through;
};
