import { describe, expect, it } from "vitest";
import {
    STORAGE_EDIT_INPUT_MAX_ARRAY_ITEMS,
    STORAGE_EDIT_INPUT_MAX_BYTES,
    STORAGE_EDIT_INPUT_MAX_DEPTH,
    STORAGE_EDIT_INPUT_MAX_OBJECT_KEYS,
    STORAGE_EDIT_INPUT_MAX_OMITTED_KEYS,
    STORAGE_EDIT_INPUT_MAX_SOURCE_BYTES,
    STORAGE_EDIT_INPUT_MAX_STRING_LENGTH,
    STORAGE_EDIT_INPUT_MAX_TOP_LEVEL_KEYS,
} from "../../../packages/io/src/constants";
import {
    isStorageEditInput,
    previewProcedureInput,
} from "../../../packages/io/src/StorageEdits/previewProcedureInput";

const utf8Bytes = (value: unknown): number =>
    new TextEncoder().encode(JSON.stringify(value)).length;

describe("previewProcedureInput", () => {
    it("keeps a small object as called", () => {
        expect(previewProcedureInput({ id: "m1", text: "hello" })).toEqual({
            omittedKeys: [],
            isTooLarge: false,
            isTruncated: false,
            value: { id: "m1", text: "hello" },
        });
    });

    it("keeps an empty object", () => {
        expect(previewProcedureInput({})).toEqual({
            omittedKeys: [],
            isTooLarge: false,
            isTruncated: false,
            value: {},
        });
    });

    it("cuts a long string and marks the preview truncated", () => {
        const text = "a".repeat(STORAGE_EDIT_INPUT_MAX_STRING_LENGTH + 8);
        const preview = previewProcedureInput({ text });

        expect(preview.isTruncated).toBe(true);
        expect(preview.isTooLarge).toBe(false);
        expect(preview.omittedKeys).toEqual([]);
        expect(preview.value?.text).toBe(
            `${"a".repeat(STORAGE_EDIT_INPUT_MAX_STRING_LENGTH - 1)}…`,
        );
    });

    it("omits a key that does not fit and keeps a later small key", () => {
        const preview = previewProcedureInput({
            blob: Object.fromEntries(
                Array.from({ length: 20 }, (_, index) => [`k${index}`, "x".repeat(128)]),
            ),
            id: "keep",
        });

        expect(preview.value).toEqual({ id: "keep" });
        expect(preview.omittedKeys).toEqual(["blob"]);
        expect(preview.isTooLarge).toBe(false);
        expect(utf8Bytes(preview.value)).toBeLessThanOrEqual(STORAGE_EDIT_INPUT_MAX_BYTES);
    });

    it("marks the preview too large when nothing fits", () => {
        const preview = previewProcedureInput({
            blob: Object.fromEntries(
                Array.from({ length: 20 }, (_, index) => [`k${index}`, "x".repeat(128)]),
            ),
        });

        expect(preview).toEqual({
            omittedKeys: [],
            isTooLarge: true,
            isTruncated: false,
            value: null,
        });
    });

    it("omits the preview when the input is not an object", () => {
        expect(previewProcedureInput("text")).toEqual({
            omittedKeys: [],
            isTooLarge: false,
            isTruncated: false,
            value: null,
        });
        expect(previewProcedureInput(["text"])).toEqual({
            omittedKeys: [],
            isTooLarge: false,
            isTruncated: false,
            value: null,
        });
    });

    it("cuts arrays and nested objects and marks the preview truncated", () => {
        const preview = previewProcedureInput({
            items: Array.from(
                { length: STORAGE_EDIT_INPUT_MAX_ARRAY_ITEMS + 2 },
                (_, index) => index,
            ),
            nested: Object.fromEntries(
                Array.from({ length: STORAGE_EDIT_INPUT_MAX_OBJECT_KEYS + 2 }, (_, index) => [
                    `k${index}`,
                    index,
                ]),
            ),
        });

        expect(preview.value?.items).toHaveLength(STORAGE_EDIT_INPUT_MAX_ARRAY_ITEMS);
        expect(Object.keys((preview.value?.nested as Record<string, unknown>) ?? {})).toHaveLength(
            STORAGE_EDIT_INPUT_MAX_OBJECT_KEYS,
        );
        expect(preview.isTruncated).toBe(true);
    });

    it("replaces values past the depth cap", () => {
        let nested: Record<string, unknown> = { leaf: true };

        for (let depth = 0; depth < STORAGE_EDIT_INPUT_MAX_DEPTH; depth += 1) {
            nested = { nested };
        }

        const preview = previewProcedureInput(nested);

        expect(preview.value).toEqual({ nested: { nested: { nested: { nested: "…" } } } });
        expect(preview.isTruncated).toBe(true);
    });

    it("keeps a nested __proto__ key on the preview", () => {
        const preview = previewProcedureInput(
            JSON.parse('{"wrap":{"__proto__":{"x":1},"keep":true}}') as unknown,
        );

        const wrap = preview.value?.wrap;

        expect(wrap).toEqual(JSON.parse('{"__proto__":{"x":1},"keep":true}') as unknown);
        expect(wrap !== null && typeof wrap === "object" && Object.hasOwn(wrap, "__proto__")).toBe(
            true,
        );
    });

    it("caps omitted key names and marks the preview truncated", () => {
        const preview = previewProcedureInput({
            keep: "ok",
            ...Object.fromEntries(
                Array.from({ length: STORAGE_EDIT_INPUT_MAX_OMITTED_KEYS + 4 }, (_, index) => [
                    `blob${index}`,
                    Object.fromEntries(
                        Array.from({ length: 20 }, (_entry, field) => [
                            `k${field}`,
                            "x".repeat(128),
                        ]),
                    ),
                ]),
            ),
        });

        expect(preview.value).toEqual({ keep: "ok" });
        expect(preview.omittedKeys).toHaveLength(STORAGE_EDIT_INPUT_MAX_OMITTED_KEYS);
        expect(preview.isTruncated).toBe(true);
        expect(preview.isTooLarge).toBe(false);
    });

    it("does not list the same cut omitted key name twice", () => {
        const prefix = `blob${"k".repeat(STORAGE_EDIT_INPUT_MAX_STRING_LENGTH)}`;
        const preview = previewProcedureInput({
            keep: "ok",
            [`${prefix}a`]: Object.fromEntries(
                Array.from({ length: 20 }, (_entry, field) => [`k${field}`, "x".repeat(128)]),
            ),
            [`${prefix}b`]: Object.fromEntries(
                Array.from({ length: 20 }, (_entry, field) => [`k${field}`, "x".repeat(128)]),
            ),
        });

        expect(preview.value).toEqual({ keep: "ok" });
        expect(preview.omittedKeys).toEqual([
            `${prefix.slice(0, STORAGE_EDIT_INPUT_MAX_STRING_LENGTH - 1)}…`,
        ]);
        expect(preview.isTruncated).toBe(true);
    });

    it("cuts a long omitted key name", () => {
        const longKey = `blob${"k".repeat(STORAGE_EDIT_INPUT_MAX_STRING_LENGTH)}`;
        const preview = previewProcedureInput({
            keep: "ok",
            [longKey]: Object.fromEntries(
                Array.from({ length: 20 }, (_entry, field) => [`k${field}`, "x".repeat(128)]),
            ),
        });

        expect(preview.value).toEqual({ keep: "ok" });
        expect(preview.omittedKeys).toEqual([
            `${longKey.slice(0, STORAGE_EDIT_INPUT_MAX_STRING_LENGTH - 1)}…`,
        ]);
        expect(preview.isTruncated).toBe(true);
    });

    it("stops walking past the top-level key cap", () => {
        const preview = previewProcedureInput(
            Object.fromEntries(
                Array.from({ length: STORAGE_EDIT_INPUT_MAX_TOP_LEVEL_KEYS + 3 }, (_, index) => [
                    `k${index}`,
                    index,
                ]),
            ),
        );

        expect(Object.keys(preview.value ?? {})).toHaveLength(
            STORAGE_EDIT_INPUT_MAX_TOP_LEVEL_KEYS,
        );
        expect(preview.omittedKeys).toEqual(["k64", "k65", "k66"]);
        expect(preview.isTruncated).toBe(true);
    });

    it("marks the preview too large when the source JSON is over the cap", () => {
        const preview = previewProcedureInput({
            text: "x".repeat(STORAGE_EDIT_INPUT_MAX_SOURCE_BYTES),
        });

        expect(preview).toEqual({
            omittedKeys: [],
            isTooLarge: true,
            isTruncated: false,
            value: null,
        });
    });

    it("marks the preview too large when source strings already exceed the cap", () => {
        const preview = previewProcedureInput({
            left: "x".repeat(40_000),
            right: "y".repeat(40_000),
        });

        expect(preview).toEqual({
            omittedKeys: [],
            isTooLarge: true,
            isTruncated: false,
            value: null,
        });
    });

    it("keeps a shared object that is not circular", () => {
        const shared = { text: "hello" };

        expect(previewProcedureInput({ left: shared, right: shared })).toEqual({
            omittedKeys: [],
            isTooLarge: false,
            isTruncated: false,
            value: { left: { text: "hello" }, right: { text: "hello" } },
        });
    });

    it("omits the preview when the input cannot be serialized", () => {
        const circular: { self?: unknown } = {};

        circular.self = circular;

        expect(previewProcedureInput(circular)).toEqual({
            omittedKeys: [],
            isTooLarge: false,
            isTruncated: false,
            value: null,
        });
    });
});

describe("isStorageEditInput", () => {
    it("accepts a stored preview", () => {
        expect(
            isStorageEditInput({
                isTooLarge: false,
                isTruncated: true,
                omittedKeys: ["blob"],
                value: { text: "hello" },
            }),
        ).toBe(true);
        expect(
            isStorageEditInput({
                isTooLarge: true,
                isTruncated: false,
                omittedKeys: [],
                value: null,
            }),
        ).toBe(true);
    });

    it("rejects a missing or malformed preview", () => {
        expect(isStorageEditInput(null)).toBe(false);
        expect(isStorageEditInput({ text: "hello" })).toBe(false);
        expect(
            isStorageEditInput({
                isTooLarge: false,
                isTruncated: false,
                omittedKeys: [1],
                value: null,
            }),
        ).toBe(false);
    });
});
