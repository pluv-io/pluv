import type { CrdtDocLike } from "@pluv/types";
import type { StorageEditRecord } from "../../storageEditRecord";

/**
 * Last outbox `seq` a saved snapshot can delete.
 *
 * Check remaining rows from oldest to newest. A row can be deleted only after
 * the listener has accepted it, and an edit can be deleted only when the
 * snapshot document already contains it. Stop at the first row that fails
 * either check, including an update this document cannot decode. Everything
 * after that row stays stored and is still delivered, even if the snapshot
 * already contains a later edit. An accepted base row is the document that
 * was loaded, so it can be deleted without that contains check.
 */
export const coveredSeq = (
    rows: readonly StorageEditRecord[],
    doc: CrdtDocLike<any, any>,
    coverEdits: boolean,
): number => {
    let through = 0;

    for (const row of rows) {
        if (!row.accepted) break;

        if (row.kind === "edit") {
            if (!coverEdits) break;

            try {
                if (!doc.containsUpdate(row.update)) break;
            } catch {
                break;
            }
        }

        through = row.seq;
    }

    return through;
};
