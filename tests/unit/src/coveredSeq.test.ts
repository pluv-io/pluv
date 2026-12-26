import type { CrdtDocLike } from "@pluv/types";
import { describe, expect, it } from "vitest";
import { coveredSeq } from "../../../packages/io/src/StorageEdits/coveredSeq";
import type { StorageEditRecord } from "../../../packages/io/src/storageEditRecord";

const doc = (contained: readonly string[]): CrdtDocLike<any, any> =>
    ({
        containsUpdate: (update: string) => contained.includes(update),
    }) as unknown as CrdtDocLike<any, any>;

const row = (
    seq: number,
    update: string,
    options?: { accepted?: boolean; kind?: StorageEditRecord["kind"] },
): StorageEditRecord => ({
    accepted: options?.accepted ?? true,
    input: { isTooLarge: false, isTruncated: false, omittedKeys: [], value: null },
    kind: options?.kind ?? "edit",
    operator: null,
    procedure: null,
    seq,
    stateVector: options?.kind === "base" ? "vector" : null,
    update,
    user: null,
    version: [],
});

describe("coveredSeq", () => {
    it("returns 0 when there are no rows", () => {
        expect(coveredSeq([], doc([]), true)).toBe(0);
    });

    it("stops at the first unaccepted row and leaves a later accepted edit", () => {
        const rows = [row(1, "one", { accepted: false }), row(2, "two", { accepted: true })];

        expect(coveredSeq(rows, doc(["one", "two"]), true)).toBe(0);
    });

    it("counts an accepted base when the snapshot is not stored", () => {
        const rows = [row(1, "document", { kind: "base" }), row(2, "edit", { accepted: false })];

        expect(coveredSeq(rows, doc([]), false)).toBe(1);
    });

    it("stops at an accepted edit the snapshot does not contain", () => {
        const rows = [row(1, "document", { kind: "base" }), row(2, "missing"), row(3, "later")];

        expect(coveredSeq(rows, doc(["later"]), true)).toBe(1);
    });

    it("does not delete an accepted edit until a snapshot can cover edits", () => {
        expect(coveredSeq([row(1, "edit")], doc(["edit"]), false)).toBe(0);
    });

    it("walks a prefix of accepted edits the snapshot contains", () => {
        const rows = [row(1, "one"), row(2, "two"), row(3, "three", { accepted: false })];

        expect(coveredSeq(rows, doc(["one", "two", "three"]), true)).toBe(2);
    });

    it("stops at an accepted edit this document cannot decode", () => {
        const throwing = {
            containsUpdate: (update: string) => {
                if (update === "bad") throw new Error("cannot decode");

                return update === "later";
            },
        } as unknown as CrdtDocLike<any, any>;

        expect(coveredSeq([row(1, "bad"), row(2, "later")], throwing, true)).toBe(0);
    });
});
