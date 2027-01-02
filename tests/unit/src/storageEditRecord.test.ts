import { describe, expect, it } from "vitest";
import { storageEditRecord } from "../../../packages/io/src/storageEditRecord";

const emptyInput = {
    omittedKeys: [],
    isTooLarge: false,
    isTruncated: false,
    value: null,
};

describe("storageEditRecord", () => {
    it("reads an old row that has no procedure input preview", () => {
        const row = storageEditRecord.read(
            JSON.stringify({
                accepted: false,
                down: "back",
                kind: "edit",
                operator: null,
                procedure: "addMessage",
                seq: 1,
                stateVector: null,
                update: "one",
                user: { id: "session-1" },
                version: [],
            }),
        );

        expect(row).toEqual({
            accepted: false,
            down: "back",
            input: emptyInput,
            kind: "edit",
            operator: null,
            procedure: "addMessage",
            seq: 1,
            stateVector: null,
            update: "one",
            user: { id: "session-1" },
            version: [],
        });
        expect(storageEditRecord.from(row)).toEqual({
            down: "back",
            input: emptyInput,
            kind: "edit",
            operator: null,
            procedure: "addMessage",
            seq: 1,
            update: "one",
            user: { id: "session-1" },
            version: [],
        });
    });

    it("reads an edit that omitted down", () => {
        const row = storageEditRecord.read(
            JSON.stringify({
                accepted: false,
                kind: "edit",
                operator: null,
                procedure: "addMessage",
                seq: 1,
                stateVector: null,
                update: "one",
                user: null,
                version: [],
            }),
        );

        expect(row.down).toBeNull();
        expect(storageEditRecord.from(row)).not.toHaveProperty("down");
    });

    it("keeps a stored procedure input preview", () => {
        const row = storageEditRecord.read(
            JSON.stringify({
                accepted: true,
                down: "back",
                input: {
                    omittedKeys: ["blob"],
                    isTooLarge: false,
                    isTruncated: true,
                    value: { text: "hello" },
                },
                kind: "edit",
                operator: null,
                procedure: "addMessage",
                seq: 2,
                stateVector: null,
                update: "two",
                user: null,
                version: [],
            }),
        );

        expect(storageEditRecord.from(row)).toMatchObject({
            input: {
                omittedKeys: ["blob"],
                isTruncated: true,
                value: { text: "hello" },
            },
            procedure: "addMessage",
        });
    });

    it("throws when a stored procedure input preview has an unexpected shape", () => {
        expect(() =>
            storageEditRecord.read(
                JSON.stringify({
                    accepted: false,
                    down: "back",
                    input: { text: "hello" },
                    kind: "edit",
                    operator: null,
                    procedure: "addMessage",
                    seq: 1,
                    stateVector: null,
                    update: "one",
                    user: null,
                    version: [],
                }),
            ),
        ).toThrow("Stored storage edit has an unexpected shape.");
    });

    it("clones procedure input when writing and reading a listener payload", () => {
        const input = {
            omittedKeys: ["blob"],
            isTooLarge: false,
            isTruncated: true,
            value: { text: "hello" },
        };
        const change = {
            down: "back",
            input,
            kind: "edit" as const,
            operator: null,
            procedure: "addMessage",
            seq: 1,
            update: "one",
            user: null,
            version: [],
        };
        const row = storageEditRecord.to(change);
        const payload = storageEditRecord.from(row);

        input.value.text = "mutated";
        input.omittedKeys.push("later");

        expect(row.input).toEqual({
            omittedKeys: ["blob"],
            isTooLarge: false,
            isTruncated: true,
            value: { text: "hello" },
        });
        expect(payload).toMatchObject({
            input: {
                omittedKeys: ["blob"],
                value: { text: "hello" },
            },
        });

        if (payload.kind === "edit" && payload.input.value) payload.input.value.text = "changed";

        expect(row.input.value).toEqual({ text: "hello" });
    });
});
