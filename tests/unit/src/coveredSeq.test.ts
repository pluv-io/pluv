import type { CrdtDocLike } from "@pluv/types";
import { describe, expect, it } from "vitest";
import { coveredDocumentSeq, coveredSeq } from "../../../packages/io/src/StorageEdits/utils";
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
    down: "",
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

describe("coveredDocumentSeq", () => {
    it("returns the assigned seq when the snapshot already deleted every row", () => {
        expect(coveredDocumentSeq([], doc([]), 4)).toBe(4);
    });

    it("keeps the deleted prefix when the first remaining row is not covered", () => {
        const rows = [row(4, "missing"), row(5, "later")];

        expect(coveredDocumentSeq(rows, doc(["later"]), 5)).toBe(3);
    });

    it("covers an unaccepted remaining row the document already contains", () => {
        const rows = [row(4, "four"), row(5, "five", { accepted: false })];

        expect(coveredDocumentSeq(rows, doc(["four", "five"]), 5)).toBe(5);
    });

    it("covers the first unaccepted seq when the document already contains it", () => {
        expect(coveredDocumentSeq([row(1, "one", { accepted: false })], doc(["one"]), 1)).toBe(1);
    });

    it("returns 0 when nothing has been assigned", () => {
        expect(coveredDocumentSeq([], doc([]), 0)).toBe(0);
    });
});
