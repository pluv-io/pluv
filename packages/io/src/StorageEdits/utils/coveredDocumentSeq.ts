import type { CrdtDocLike } from "@pluv/types";
import type { StorageEditRecord } from "../../storageEditRecord";

/**
 * Edit `seq` this document covers. Walk remaining rows in `seq` order and stop
 * at the first edit the document does not contain. Listener acceptance does
 * not change that walk: an unaccepted row the document already has is still
 * covered. Snapshot capture deletes the covered prefix, so remaining rows can
 * start after that prefix. An empty outbox covers every assigned `seq`.
 */
export const coveredDocumentSeq = (
    rows: readonly StorageEditRecord[],
    doc: CrdtDocLike<any, any>,
    assignedSeq: number,
): number => {
    let through = 0;

    for (const row of rows) {
        if (row.kind === "edit") {
            try {
                if (!doc.containsUpdate(row.update)) break;
            } catch {
                break;
            }
        }

        through = row.seq;
    }

    if (through > 0) return through;

    if (rows.length === 0) return assignedSeq;

    return Math.max((rows[0]?.seq ?? 1) - 1, 0);
};
