import type { JsonObject, OperatorUser } from "@pluv/types";
import type { IODefs } from "./IODefs";
import { emptyProcedureInputPreview, isStorageEditInput } from "./StorageEdits/utils";
import type { IOStorageEdit, IOStorageEditDraft, IOStorageEditInput } from "./types";

/**
 * One `base` or `edit` waiting in the room's persistence. `seq` is the primary
 * key. `accepted` means the listener has returned. The row still stays until a
 * snapshot that contains it has been stored.
 */
export type StorageEditRecord = {
    accepted: boolean;
    down: string | null;
    input: IOStorageEditInput;
    kind: "base" | "edit";
    operator: OperatorUser | null;
    procedure: string | null;
    seq: number;
    stateVector: string | null;
    update: string;
    user: unknown;
    version: readonly (readonly [string, number])[];
};

const cloneValue = (value: JsonObject | null): JsonObject | null =>
    value ? (JSON.parse(JSON.stringify(value)) as JsonObject) : null;

const cloneInput = (input: IOStorageEditInput): IOStorageEditInput => ({
    isTooLarge: input.isTooLarge,
    isTruncated: input.isTruncated,
    omittedKeys: [...input.omittedKeys],
    value: cloneValue(input.value),
});

const clone = (record: StorageEditRecord): StorageEditRecord => ({
    accepted: record.accepted,
    down: record.down,
    input: cloneInput(record.input),
    kind: record.kind,
    operator: record.operator ? { ...record.operator } : null,
    procedure: record.procedure,
    seq: record.seq,
    stateVector: record.stateVector,
    update: record.update,
    user: record.user,
    version: record.version.map((pair) => [pair[0], pair[1]] as const),
});

const isOperator = (value: unknown): value is OperatorUser => {
    if (!value || typeof value !== "object") return false;

    const operator = value as { id?: unknown; imageUrl?: unknown; name?: unknown };

    return (
        typeof operator.id === "string" &&
        typeof operator.name === "string" &&
        (operator.imageUrl === null || typeof operator.imageUrl === "string")
    );
};

const isVersion = (value: unknown): value is readonly (readonly [string, number])[] => {
    if (!Array.isArray(value)) return false;

    return value.every(
        (pair) =>
            Array.isArray(pair) &&
            pair.length === 2 &&
            typeof pair[0] === "string" &&
            typeof pair[1] === "number" &&
            Number.isFinite(pair[1]),
    );
};

const readInput = (value: unknown): IOStorageEditInput => {
    if (value === undefined) return emptyProcedureInputPreview();

    if (!isStorageEditInput(value)) {
        throw new Error("Stored storage edit has an unexpected shape.");
    }

    return cloneInput(value);
};

/** Reads one outbox row. Throws when the stored JSON is not that shape. */
const read = (data: string): StorageEditRecord => {
    let parsed: unknown;

    try {
        parsed = JSON.parse(data);
    } catch (error) {
        throw new Error("Stored storage edit is not valid JSON.", { cause: error });
    }

    if (!parsed || typeof parsed !== "object") {
        throw new Error("Stored storage edit has an unexpected shape.");
    }

    const record = parsed as {
        accepted?: unknown;
        down?: unknown;
        input?: unknown;
        kind?: unknown;
        operator?: unknown;
        procedure?: unknown;
        seq?: unknown;
        stateVector?: unknown;
        update?: unknown;
        user?: unknown;
        version?: unknown;
    };
    const seq = record.seq;

    if (
        (record.kind !== "base" && record.kind !== "edit") ||
        typeof record.accepted !== "boolean" ||
        typeof record.update !== "string" ||
        (record.down !== undefined && record.down !== null && typeof record.down !== "string") ||
        typeof seq !== "number" ||
        !Number.isInteger(seq) ||
        seq < 1 ||
        (record.procedure !== null && typeof record.procedure !== "string") ||
        (record.stateVector !== null && typeof record.stateVector !== "string") ||
        (record.operator !== null && !isOperator(record.operator)) ||
        !isVersion(record.version) ||
        !("user" in record)
    ) {
        throw new Error("Stored storage edit has an unexpected shape.");
    }

    return clone({
        accepted: record.accepted,
        down: typeof record.down === "string" ? record.down : null,
        input: readInput("input" in record ? record.input : undefined),
        kind: record.kind,
        operator: record.operator === null ? null : { ...record.operator },
        procedure: record.procedure,
        seq,
        stateVector: record.stateVector,
        update: record.update,
        user: record.user,
        version: record.version,
    });
};

/** The durable row for one edit the listener has not yet accepted. */
const to = <T extends IODefs = IODefs>(change: IOStorageEdit<T>): StorageEditRecord => {
    if (change.kind === "base") {
        return {
            accepted: false,
            down: null,
            input: emptyProcedureInputPreview(),
            kind: "base",
            operator: null,
            procedure: null,
            seq: change.seq,
            stateVector: change.stateVector,
            update: change.update,
            user: null,
            version: [],
        };
    }

    return {
        accepted: false,
        down: change.down ?? null,
        input: cloneInput(change.input),
        kind: "edit",
        operator: change.operator,
        procedure: change.procedure,
        seq: change.seq,
        stateVector: null,
        update: change.update,
        user: change.user,
        version: change.version,
    };
};

/** The listener payload for one stored row. */
const from = <T extends IODefs = IODefs>(record: StorageEditRecord): IOStorageEdit<T> => {
    if (record.kind === "base") {
        return {
            kind: "base",
            seq: record.seq,
            stateVector: record.stateVector ?? "",
            update: record.update,
        };
    }

    return {
        ...(typeof record.down === "string" ? { down: record.down } : {}),
        input: cloneInput(record.input),
        kind: "edit",
        operator: record.operator,
        procedure: record.procedure,
        seq: record.seq,
        update: record.update,
        user: record.user as IOStorageEditDraft<T>["user"],
        version: record.version,
    };
};

export const storageEditRecord = { clone, from, read, to };
