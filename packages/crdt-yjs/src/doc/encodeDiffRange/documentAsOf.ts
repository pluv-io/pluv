import { Doc as YDoc, applyUpdate, decodeUpdate, encodeStateAsUpdate } from "yjs";
import * as stateVector from "./stateVector";
import type { ClientClocks, ContentRun, DeletedRun } from "./types";
import * as writeUpdate from "./writeUpdate";

/**
 * Keep the first `keptLength` units of a run.
 * The decoded run is thrown away after it is written back out.
 */
const shorten = (run: ContentRun, keptLength: number) => {
    run.length = keptLength;

    if (typeof run.content?.str === "string") {
        run.content.str = run.content.str.slice(0, keptLength);
        return;
    }

    if (typeof run.content?.len === "number") {
        run.content.len = keptLength;
        return;
    }

    // Arrays and other multi-unit content know how to split themselves.
    run.content?.splice?.(keptLength);
};

/** Keep a run that starts before `clock`. Cut it when it runs past `clock`. */
const retainRun = (run: ContentRun, clock: number): boolean => {
    if (run.id.clock >= clock) return false;

    const end = run.id.clock + run.length;

    if (end > clock) shorten(run, clock - run.id.clock);

    return run.length > 0;
};

/** The part of a delete that names content still below `clock`. */
const clipDelete = (run: DeletedRun, clock: number): DeletedRun | null => {
    const end = Math.min(run.clock + run.len, clock);

    if (end <= run.clock) return null;

    return { clock: run.clock, len: end - run.clock };
};

const runsBefore = (runs: ContentRun[], limit: ClientClocks): ContentRun[] =>
    runs.filter((run) => retainRun(run, stateVector.clockOf(limit, run.id.client)));

const deletesBefore = (
    byClient: Map<number, DeletedRun[]>,
    limit: ClientClocks,
): Map<number, DeletedRun[]> => {
    const kept = new Map<number, DeletedRun[]>();

    for (const [client, runs] of byClient) {
        const clock = stateVector.clockOf(limit, client);
        const clipped: DeletedRun[] = [];

        for (const run of runs) {
            const next = clipDelete(run, clock);

            if (next) clipped.push(next);
        }

        if (clipped.length > 0) kept.set(client, clipped);
    }

    return kept;
};

/** A fresh document containing only what `vector` had already seen. */
export const documentAsOf = (doc: YDoc, vector: string): YDoc => {
    const limit = stateVector.readClocks(vector);
    const head = decodeUpdate(encodeStateAsUpdate(doc));
    const copy = new YDoc();

    applyUpdate(
        copy,
        writeUpdate.writeUpdate(
            runsBefore(head.structs as ContentRun[], limit),
            deletesBefore(head.ds.clients, limit),
        ),
    );

    return copy;
};
