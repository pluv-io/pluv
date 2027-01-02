import { describe, expect, it } from "vitest";
import { SeenUpdates } from "../../../packages/io/src/StorageEdits/utils";
import type { StorageEditRecord } from "../../../packages/io/src/storageEditRecord";

const record = (seq: number, update: string, accepted = false): StorageEditRecord => ({
    accepted,
    down: "",
    input: { isTooLarge: false, isTruncated: false, omittedKeys: [], value: null },
    kind: "edit",
    operator: null,
    procedure: null,
    seq,
    stateVector: null,
    update,
    user: null,
    version: [],
});

describe("SeenUpdates", () => {
    it("treats a queued update as seen until it is released", () => {
        const seen = new SeenUpdates();

        seen.hold("one");

        expect(seen.has("one")).toBe(true);

        seen.release("one");

        expect(seen.has("one")).toBe(false);
    });

    it("keeps a queued update once its row is remembered", () => {
        const seen = new SeenUpdates();

        seen.hold("one");
        seen.remember([record(1, "one")]);
        seen.release("one");

        expect(seen.has("one")).toBe(true);
    });

    it("treats an update as known once its row is remembered", () => {
        const seen = new SeenUpdates();

        expect(seen.has("one")).toBe(false);

        seen.remember([record(1, "one")]);

        expect(seen.has("one")).toBe(true);
    });

    it("keeps an unaccepted update when rows through that seq are forgotten", () => {
        const seen = new SeenUpdates();

        seen.remember([record(1, "one")]);
        seen.forgetThrough(1);

        expect(seen.has("one")).toBe(true);
    });

    it("forgets an accepted update through its seq and keeps a later one", () => {
        const seen = new SeenUpdates();

        seen.remember([record(1, "one"), record(2, "two")]);
        seen.accept([1, 2]);
        seen.forgetThrough(1);

        expect(seen.has("one")).toBe(false);
        expect(seen.has("two")).toBe(true);
    });

    it("forgets a row that was stored already accepted", () => {
        const seen = new SeenUpdates();

        seen.remember([record(1, "one", true)]);
        seen.forgetThrough(1);

        expect(seen.has("one")).toBe(false);
    });

    it("forgets nothing through seq 0", () => {
        const seen = new SeenUpdates();

        seen.remember([record(1, "one", true)]);
        seen.forgetThrough(0);

        expect(seen.has("one")).toBe(true);
    });
});
