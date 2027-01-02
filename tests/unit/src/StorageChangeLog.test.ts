import { describe, expect, it, vi } from "vitest";
import { StorageChangeLog } from "../../../packages/io/src/StorageChangeLog";
import type { IOStorageEditDraft } from "../../../packages/io/src/types";

const draft = (update: string): IOStorageEditDraft => ({
    down: `down:${update}`,
    input: { isTooLarge: false, isTruncated: false, omittedKeys: [], value: null },
    operator: null,
    procedure: null,
    update,
    user: null,
    version: [],
});

describe("StorageChangeLog", () => {
    it("leaves a write during delivery unstamped", async () => {
        let seq = 0;
        const delivered: number[][] = [];
        const log = new StorageChangeLog({
            getContext: async () => ({}),
            intervalMs: 60_000,
            keepAlive: () => undefined,
            onAccepted: async () => undefined,
            onEdits: (event) => {
                delivered.push(event.changes.map((change) => change.seq));
                log.push([draft(`write-${event.changes[0]?.seq ?? 0}`)]);
            },
            prepare: async (drafts) =>
                drafts.map((change) => ({
                    ...change,
                    kind: "edit" as const,
                    seq: (seq += 1),
                })),
            room: "storage-edits-write-back",
        });

        log.push([draft("origin")]);

        await log.flush();

        expect(delivered).toEqual([[1]]);
        expect(log.unstamped().map((change) => change.update)).toEqual(["write-1"]);

        log.detach();
    });

    it("leaves a write during a thrown delivery unstamped", async () => {
        const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
        let seq = 0;
        let writes = 0;
        const delivered: number[][] = [];
        const log = new StorageChangeLog({
            getContext: async () => ({}),
            intervalMs: 60_000,
            keepAlive: () => undefined,
            onAccepted: async () => undefined,
            onEdits: (event) => {
                delivered.push(event.changes.map((change) => change.seq));
                writes += 1;
                log.push([draft(`write-${writes}`)]);

                if (writes === 1) throw new Error("listener failed");
            },
            prepare: async (drafts) =>
                drafts.map((change) => ({
                    ...change,
                    kind: "edit" as const,
                    seq: (seq += 1),
                })),
            room: "storage-edits-write-back-throw",
        });

        log.push([draft("origin")]);

        await log.flush();

        expect(delivered).toEqual([[1]]);
        expect(log.unstamped().map((change) => change.update)).toEqual(["write-1"]);

        await log.flush();

        expect(delivered).toEqual([[1], [1, 2]]);
        expect(log.unstamped().map((change) => change.update)).toEqual(["write-2"]);

        log.detach();
        errors.mockRestore();
    });
});
