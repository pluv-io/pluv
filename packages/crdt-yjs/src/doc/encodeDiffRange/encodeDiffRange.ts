import { toUint8Array } from "js-base64";
import { Doc as YDoc, encodeStateAsUpdate, equalSnapshots, snapshot } from "yjs";
import * as documentAsOf from "./documentAsOf";
import * as stateVector from "./stateVector";

/**
 * Bytes for the operations in `(from, to]`, or `null` when that span is empty.
 *
 * Copy the document as it was at `to`, then export from `from` to that copy.
 * An item that crosses the clock is cut, so one insert of "abcdef" can yield "abc".
 * An empty `from` means the other copy has nothing. Both values are `getStateVector()` bytes.
 */
export const encodeDiffRange = (doc: YDoc, from: string, to: string): Uint8Array | null => {
    if (!stateVector.hasItemsBetween(from, to)) return null;

    const before = documentAsOf.documentAsOf(doc, from);
    const after = documentAsOf.documentAsOf(doc, to);

    try {
        if (equalSnapshots(snapshot(before), snapshot(after))) return null;

        // `after` already stops at `to`, so this export ends there too.
        return from ? encodeStateAsUpdate(after, toUint8Array(from)) : encodeStateAsUpdate(after);
    } finally {
        before.destroy();
        after.destroy();
    }
};
