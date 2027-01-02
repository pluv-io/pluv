import type {
    DocApplyEncodedStateParams,
    DocBatchApplyEncodedStateParams,
    DocSubscribeCallbackParams,
} from "@pluv/crdt";
import type { CrdtDocLike } from "@pluv/types";
import { fromUint8Array, toUint8Array } from "js-base64";
import type { Container } from "loro-crdt";
import {
    decodeImportBlobMeta,
    LoroCounter,
    LoroDoc,
    LoroText,
    UndoManager,
    VersionVector,
} from "loro-crdt";
import { getLoroShare, hydrateTopLevel } from "../schema/hydrate";
import type { InferLoroJson, InferLoroStorage } from "../schema/lSchema";
import type { LoroSchema } from "./LoroSchema";
import { PendingSpans } from "./PendingSpans";

const MAX_UNDO_STEPS = 100;
const MERGE_INTERVAL_MS = 1_000;
const PLUV_ID_FIELD = "__$pluv";

const clocksFromVector = (
    clocks: Iterable<readonly [unknown, number]>,
): readonly (readonly [string, number])[] =>
    [...clocks]
        .map(([id, clock]) => [String(id), clock] as const)
        // oxlint-disable-next-line unicorn/no-array-sort -- the map already returned a new array
        .sort((left, right) => (left[0] < right[0] ? -1 : left[0] > right[0] ? 1 : 0));

export interface CrdtLoroDocParams<TSchema extends LoroSchema = LoroSchema> {
    /** Build the schema shares and seed them. An empty document skips that. */
    hydrate?: boolean;
    schema: TSchema;
    seed?: Record<string, unknown>;
}

export class CrdtLoroDoc<TSchema extends LoroSchema = LoroSchema> implements CrdtDocLike<
    LoroDoc,
    InferLoroStorage<TSchema>,
    InferLoroJson<TSchema>
> {
    public value: LoroDoc = new LoroDoc();

    #_importOrigin: string | null = null;
    #_pendingSpans = new PendingSpans();
    #_schema: TSchema;
    #_storage: InferLoroStorage<TSchema>;
    #_freed = false;
    #_undoManager: UndoManager | null = null;

    constructor(params: CrdtLoroDocParams<TSchema>) {
        const { hydrate = false, schema, seed } = params;

        this.#_schema = schema;

        if (hydrate) {
            this.#_storage = hydrateTopLevel(this.value, schema, seed) as InferLoroStorage<TSchema>;
            if (Object.keys(schema.shape).length) this.#_setPluvId();
        } else {
            this.#_storage = {} as InferLoroStorage<TSchema>;
        }

        this.value.commit();
    }

    public applyEncodedState(params: DocApplyEncodedStateParams): this {
        const update =
            typeof params.update === "string" ? toUint8Array(params.update) : params.update;

        if (!update) return this;

        this.#_import(update, params.origin);

        return this;
    }

    public batchApplyEncodedState(params: DocBatchApplyEncodedStateParams): this {
        const updates = params.updates ?? [];

        const filtered = updates.reduce<Uint8Array[]>((acc, update) => {
            if (!update) return acc;

            if (typeof update === "string") {
                acc.push(toUint8Array(update));
                return acc;
            }

            if (typeof update === "object") {
                acc.push(update);
                return acc;
            }

            return acc;
        }, []);

        if (!filtered.length) return this;

        const [first] = filtered;

        if (filtered.length === 1 && first) {
            this.#_import(first, params.origin);

            return this;
        }

        this.#_importOrigin = params.origin ?? null;

        try {
            this.#_pendingSpans.record(this.value.importBatch(filtered));
        } finally {
            this.#_importOrigin = null;
        }

        return this;
    }

    public captureUpdate(fn: () => void): string | null {
        const from = this.value.oplogVersion();

        try {
            fn();
            this.value.commit();

            const after = this.value.oplogVersion();

            try {
                if (from.compare(after) === 0) return null;

                const update = fromUint8Array(this.value.export({ mode: "update", from }));

                return update === "" ? null : update;
            } finally {
                after.free();
            }
        } finally {
            from.free();
        }
    }

    public captureDown(update: string): string {
        if (!update) throw new Error("Could not capture a compensating storage update.");

        // Copy the before state, apply `update`, revert to those frontiers,
        // then export the difference. This document stays unchanged.
        const copy = this.value.fork();
        const before = copy.frontiers();
        const start = copy.oplogVersion();

        try {
            copy.import(toUint8Array(update));
            copy.commit();

            const version = copy.oplogVersion();

            try {
                if (start.compare(version) === 0) {
                    throw new Error("Could not capture a compensating storage update.");
                }

                copy.revertTo(before);
                copy.commit();

                const down = fromUint8Array(copy.export({ mode: "update", from: version }));
                const emptyDoc = new LoroDoc();

                try {
                    const empty = fromUint8Array(emptyDoc.export({ mode: "update" }));

                    if (!down || down === empty) {
                        throw new Error("Could not capture a compensating storage update.");
                    }

                    return down;
                } finally {
                    emptyDoc.free();
                }
            } finally {
                version.free();
            }
        } finally {
            start.free();
            copy.free();
        }
    }

    public canRedo(): boolean {
        if (!this.#_undoManager) return false;

        return this.#_undoManager.canRedo();
    }

    public canUndo(): boolean {
        if (!this.#_undoManager) return false;

        return this.#_undoManager.canUndo();
    }

    public destroy(): void {
        if (this.#_freed) return;

        this.#_freed = true;
        this.#_undoManager?.free();
        this.#_undoManager = null;
        this.value.free();
    }

    public get(key?: undefined): InferLoroStorage<TSchema>;
    public get<TKey extends keyof InferLoroStorage<TSchema>>(
        key: TKey,
    ): InferLoroStorage<TSchema>[TKey];
    public get<TKey extends keyof InferLoroStorage<TSchema>>(
        key?: TKey,
    ): InferLoroStorage<TSchema> | InferLoroStorage<TSchema>[TKey] {
        if (typeof key === "undefined") return this.#_storage;

        return this.#_storage[key as TKey];
    }

    public encodeDiff(stateVector: string): string {
        if (!stateVector) return fromUint8Array(this.value.export({ mode: "update" }));

        const from = VersionVector.decode(toUint8Array(stateVector));

        try {
            return fromUint8Array(this.value.export({ mode: "update", from }));
        } finally {
            from.free();
        }
    }

    public getEncodedState(): string {
        return fromUint8Array(this.value.export({ mode: "snapshot" }));
    }

    public getStateVector(): string {
        const version = this.value.oplogVersion();

        try {
            return fromUint8Array(version.encode());
        } finally {
            version.free();
        }
    }

    public readStateVersion(encoded: string): readonly (readonly [string, number])[] {
        if (!encoded) return [];

        const version = VersionVector.decode(toUint8Array(encoded));

        try {
            return clocksFromVector(version.toJSON());
        } finally {
            version.free();
        }
    }

    public readUpdateVersion(update: string): readonly (readonly [string, number])[] {
        if (!update) return [];

        const meta = decodeImportBlobMeta(toUint8Array(update), false);

        try {
            return clocksFromVector(meta.partialEndVersionVector.toJSON());
        } finally {
            meta.partialStartVersionVector.free();
            meta.partialEndVersionVector.free();
        }
    }

    public containsUpdate(update: string): boolean {
        if (!update) return true;

        // A delete moves the oplog version, so the end clocks are enough.
        // A snapshot that stopped earlier is behind those clocks.
        const version = this.value.oplogVersion();

        try {
            const have = new Map<string, number>();

            for (const [peer, counter] of version.toJSON()) {
                have.set(peer, counter);
            }

            for (const [peer, counter] of this.readUpdateVersion(update)) {
                if ((have.get(peer) ?? 0) < counter) return false;
            }

            return true;
        } finally {
            version.free();
        }
    }

    public hasPending(): boolean {
        return this.#_pendingSpans.isPending;
    }

    public canDetectPending(): boolean {
        return true;
    }

    public toJson(): InferLoroJson<TSchema>;
    public toJson<TKey extends keyof InferLoroJson<TSchema>>(
        type: TKey,
    ): InferLoroJson<TSchema>[TKey];
    public toJson<TKey extends keyof InferLoroJson<TSchema>>(type?: TKey) {
        const serialized = this.value.toJSON() as Record<string, unknown>;

        if (typeof type === "string") {
            const container = this.#_storage[type] as unknown as Container | undefined;

            if (container) {
                return container instanceof LoroText
                    ? container.toString()
                    : container instanceof LoroCounter
                      ? container.value
                      : container.toJSON!();
            }

            return (serialized[type] ?? null) as InferLoroJson<TSchema>[TKey];
        }

        const { [PLUV_ID_FIELD]: _pluvId, ...json } = serialized;

        return json as InferLoroJson<TSchema>;
    }

    public isDirty(): boolean {
        return !!this.value.oplogFrontiers().length;
    }

    public isEmpty(): boolean {
        const serialized = this.value.toJSON();

        return !serialized || !Object.keys(serialized).length;
    }

    public rebuildStorage(): this {
        const isBuilt = !!Object.keys(this.#_storage).length;

        if (isBuilt) {
            console.warn("Attempted to rebuild storage multiple times");
            return this;
        }

        this.#_storage = Object.entries(this.#_schema.shape).reduce((acc, [key, node]) => {
            Object.assign(acc, { [key]: getLoroShare(this.value, key, node.kind) });
            return acc;
        }, {} as InferLoroStorage<TSchema>);

        return this.track();
    }

    public redo(): this {
        this.#_undoManager?.redo();

        return this;
    }

    public subscribe(
        listener: (
            params: DocSubscribeCallbackParams<
                LoroDoc,
                InferLoroStorage<TSchema>,
                InferLoroJson<TSchema>
            >,
        ) => void,
    ): () => void {
        return this.value.subscribe((event) => {
            const from = this.value.frontiersToVV(event.from);
            let update: string;

            try {
                update = fromUint8Array(this.value.export({ mode: "update", from }));
            } finally {
                from.free();
            }

            const origin =
                event.by === "import"
                    ? (this.#_importOrigin ?? (event.origin || null))
                    : event.origin || null;

            listener({
                doc: this,
                local: event.by === "local",
                origin,
                update,
            });
        });
    }

    #_import(update: Uint8Array, origin?: string): void {
        this.#_importOrigin = origin ?? null;

        try {
            this.#_pendingSpans.record(this.value.import(update));
        } finally {
            this.#_importOrigin = null;
        }
    }

    public track(): this {
        if (this.#_undoManager) {
            this.#_undoManager.clear();
            this.#_undoManager.free();

            this.#_undoManager = null;
        }

        this.#_undoManager = new UndoManager(this.value, {
            maxUndoSteps: MAX_UNDO_STEPS,
            mergeInterval: MERGE_INTERVAL_MS,
        });

        return this;
    }

    /**
     * @description Unlike Yjs, this method is required to be called after each loro operation.
     * @date January 12, 2025
     */
    public transact(fn: () => void): this {
        fn();

        this.value.commit();

        return this;
    }

    public undo(): this {
        this.#_undoManager?.undo();

        return this;
    }

    #_setPluvId() {
        const text = this.value.getText(PLUV_ID_FIELD);
        const id = typeof crypto !== "undefined" ? crypto.randomUUID() : Math.random().toString();

        text.insert(0, id);
    }
}
