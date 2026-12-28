import type { Json, JsonObject } from "@pluv/types";
import {
    STORAGE_EDIT_INPUT_MAX_ARRAY_ITEMS,
    STORAGE_EDIT_INPUT_MAX_BYTES,
    STORAGE_EDIT_INPUT_MAX_DEPTH,
    STORAGE_EDIT_INPUT_MAX_OBJECT_KEYS,
    STORAGE_EDIT_INPUT_MAX_OMITTED_KEYS,
    STORAGE_EDIT_INPUT_MAX_SOURCE_BYTES,
    STORAGE_EDIT_INPUT_MAX_STRING_LENGTH,
    STORAGE_EDIT_INPUT_MAX_TOP_LEVEL_KEYS,
} from "../../constants";
import type { IOStorageEditInput } from "../../types";

const ELLIPSIS = "…";
const PLACEHOLDER = "…";

export type ProcedureInputPreview = IOStorageEditInput;

type TruncatedValue = {
    truncated: boolean;
    value: Json;
};

type SourceRead =
    | { status: "ok"; parsed: unknown }
    | { status: "too-large" }
    | { status: "invalid" };

type FittedPreview = {
    omittedKeys: string[];
    preview: JsonObject;
    truncated: boolean;
};

export const emptyProcedureInputPreview = (): ProcedureInputPreview => ({
    isTooLarge: false,
    isTruncated: false,
    omittedKeys: [],
    value: null,
});

const tooLargePreview = (): ProcedureInputPreview => ({
    ...emptyProcedureInputPreview(),
    isTooLarge: true,
});

const previewOf = (
    value: JsonObject,
    isTruncated: boolean,
    omittedKeys: readonly string[],
): ProcedureInputPreview => ({
    isTooLarge: false,
    isTruncated,
    omittedKeys,
    value,
});

const utf8Bytes = (value: string): number => new TextEncoder().encode(value).length;

const jsonBytes = (value: unknown): number => utf8Bytes(JSON.stringify(value));

const isPlainObject = (value: unknown): value is JsonObject =>
    !!value && typeof value === "object" && !Array.isArray(value);

const isOmittedKeys = (value: unknown): value is readonly string[] =>
    Array.isArray(value) && value.every((key) => typeof key === "string");

/** Stored preview shape. Truncation limits belong to the writer. */
export const isStorageEditInput = (value: unknown): value is IOStorageEditInput => {
    if (!isPlainObject(value)) return false;

    return (
        (value.value === null || isPlainObject(value.value)) &&
        isOmittedKeys(value.omittedKeys) &&
        typeof value.isTooLarge === "boolean" &&
        typeof value.isTruncated === "boolean"
    );
};

const fitsBudget = (value: unknown): boolean => jsonBytes(value) <= STORAGE_EDIT_INPUT_MAX_BYTES;

const withKey = (preview: JsonObject, key: string, value: Json): JsonObject =>
    Object.fromEntries([...Object.entries(preview), [key, value]]);

/**
 * True when the args already contain more string bytes than the source cap.
 * Shared objects are counted once. Cycles are left for stringify to reject.
 */
const sourceStringsExceedCap = (data: unknown): boolean => {
    const seen = new WeakSet<WeakKey>();
    let bytes = 0;

    const walk = (value: unknown): boolean => {
        if (typeof value === "string") {
            bytes += utf8Bytes(value);

            return bytes > STORAGE_EDIT_INPUT_MAX_SOURCE_BYTES;
        }

        if (!value || typeof value !== "object" || seen.has(value)) return false;

        seen.add(value);

        if (Array.isArray(value)) return value.some(walk);

        return Object.entries(value).some(([key, child]) => {
            bytes += utf8Bytes(key);

            return bytes > STORAGE_EDIT_INPUT_MAX_SOURCE_BYTES || walk(child);
        });
    };

    return walk(data);
};

/** JSON-roundtrip so Date, undefined, and circular values cannot reach the walker. */
const readSource = (data: unknown): SourceRead => {
    try {
        if (sourceStringsExceedCap(data)) return { status: "too-large" };

        const encoded = JSON.stringify(data);

        if (encoded === undefined) return { status: "invalid" };

        if (utf8Bytes(encoded) > STORAGE_EDIT_INPUT_MAX_SOURCE_BYTES) {
            return { status: "too-large" };
        }

        return { status: "ok", parsed: JSON.parse(encoded) as unknown };
    } catch {
        return { status: "invalid" };
    }
};

const cutString = (value: string, max: number): { truncated: boolean; value: string } => {
    if (value.length <= max) return { truncated: false, value };

    if (max <= ELLIPSIS.length) return { truncated: true, value: ELLIPSIS.slice(0, max) };

    return { truncated: true, value: `${value.slice(0, max - ELLIPSIS.length)}${ELLIPSIS}` };
};

const truncateArray = (value: readonly unknown[], depth: number): TruncatedValue => {
    let truncated = value.length > STORAGE_EDIT_INPUT_MAX_ARRAY_ITEMS;
    const items = value.slice(0, STORAGE_EDIT_INPUT_MAX_ARRAY_ITEMS).map((item) => {
        const walked = truncateValue(item, depth + 1);

        if (walked.truncated) truncated = true;

        return walked.value;
    });

    return { truncated, value: items };
};

const truncateObject = (value: JsonObject, depth: number): TruncatedValue => {
    const entries = Object.entries(value);
    let truncated = entries.length > STORAGE_EDIT_INPUT_MAX_OBJECT_KEYS;
    const next = Object.fromEntries(
        entries.slice(0, STORAGE_EDIT_INPUT_MAX_OBJECT_KEYS).map(([key, child]) => {
            const walked = truncateValue(child, depth + 1);

            if (walked.truncated) truncated = true;

            return [key, walked.value];
        }),
    );

    return { truncated, value: next };
};

const truncateValue = (value: unknown, depth: number): TruncatedValue => {
    if (value === null || typeof value === "boolean") return { truncated: false, value };

    if (typeof value === "number") {
        return Number.isFinite(value)
            ? { truncated: false, value }
            : { truncated: true, value: null };
    }

    if (typeof value === "string") return cutString(value, STORAGE_EDIT_INPUT_MAX_STRING_LENGTH);

    if (depth >= STORAGE_EDIT_INPUT_MAX_DEPTH) return { truncated: true, value: PLACEHOLDER };

    if (Array.isArray(value)) return truncateArray(value, depth);

    if (isPlainObject(value)) return truncateObject(value, depth);

    return { truncated: true, value: PLACEHOLDER };
};

const fitsWithKey = (preview: JsonObject, key: string, value: Json): boolean =>
    fitsBudget(withKey(preview, key, value));

/** Longest prefix of `value` that still fits, with an ellipsis when anything was cut. */
const shrinkStringToFit = (preview: JsonObject, key: string, value: string): string | null => {
    if (fitsWithKey(preview, key, value)) return value;

    let best: string | null = fitsWithKey(preview, key, ELLIPSIS)
        ? ELLIPSIS
        : fitsWithKey(preview, key, "")
          ? ""
          : null;
    let low = 0;
    let high = value.length;

    while (low <= high) {
        const mid = Math.floor((low + high) / 2);
        const candidate = `${value.slice(0, mid)}${ELLIPSIS}`;

        if (fitsWithKey(preview, key, candidate)) {
            best = candidate;
            low = mid + 1;
        } else {
            high = mid - 1;
        }
    }

    return best;
};

const omitKey = (fitted: FittedPreview, key: string, truncated: boolean): FittedPreview => {
    const name = cutString(key, STORAGE_EDIT_INPUT_MAX_STRING_LENGTH);
    const listFull = fitted.omittedKeys.length >= STORAGE_EDIT_INPUT_MAX_OMITTED_KEYS;
    const alreadyListed = fitted.omittedKeys.includes(name.value);

    if (listFull || alreadyListed) {
        return {
            omittedKeys: fitted.omittedKeys,
            preview: fitted.preview,
            truncated: true,
        };
    }

    return {
        omittedKeys: [...fitted.omittedKeys, name.value],
        preview: fitted.preview,
        truncated: fitted.truncated || truncated || name.truncated,
    };
};

const addKey = (
    fitted: FittedPreview,
    key: string,
    value: Json,
    truncated: boolean,
): FittedPreview => {
    if (fitsWithKey(fitted.preview, key, value)) {
        return {
            omittedKeys: fitted.omittedKeys,
            preview: withKey(fitted.preview, key, value),
            truncated: fitted.truncated || truncated,
        };
    }

    if (typeof value === "string") {
        const shrunk = shrinkStringToFit(fitted.preview, key, value);

        if (shrunk !== null) {
            return {
                omittedKeys: fitted.omittedKeys,
                preview: withKey(fitted.preview, key, shrunk),
                truncated: true,
            };
        }
    }

    return omitKey(fitted, key, truncated);
};

const fitPreview = (input: JsonObject): FittedPreview => {
    let fitted: FittedPreview = { omittedKeys: [], preview: {}, truncated: false };
    const keys = Object.keys(input);

    for (const [index, key] of keys.entries()) {
        if (index >= STORAGE_EDIT_INPUT_MAX_TOP_LEVEL_KEYS) {
            fitted = omitKey(fitted, key, true);
            continue;
        }

        const walked = truncateValue(input[key], 1);

        fitted = addKey(fitted, key, walked.value, walked.truncated);
    }

    return fitted;
};

/**
 * Best-effort preview of server-run storage procedure args. A throw here must
 * not fail the write: callers omit the preview and still record the edit.
 */
export const previewProcedureInput = (data: unknown): ProcedureInputPreview => {
    try {
        const source = readSource(data);

        if (source.status === "too-large") return tooLargePreview();

        if (source.status === "invalid") return emptyProcedureInputPreview();

        if (!isPlainObject(source.parsed)) return emptyProcedureInputPreview();

        if (Object.keys(source.parsed).length === 0) return previewOf({}, false, []);

        const fitted = fitPreview(source.parsed);

        if (Object.keys(fitted.preview).length === 0) return tooLargePreview();

        return previewOf(fitted.preview, fitted.truncated, fitted.omittedKeys);
    } catch {
        return emptyProcedureInputPreview();
    }
};
