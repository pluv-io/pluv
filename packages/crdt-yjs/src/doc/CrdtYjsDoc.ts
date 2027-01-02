import type {
    DocApplyEncodedStateParams,
    DocBatchApplyEncodedStateParams,
    DocSubscribeCallbackParams,
} from "@pluv/crdt";
import type { CrdtDocLike } from "@pluv/types";
import { fromUint8Array, toUint8Array } from "js-base64";
import {
    AbstractType,
    ContentEmbed,
    ContentFormat,
    ContentString,
    UndoManager,
    Array as YArray,
    Doc as YDoc,
    Map as YMap,
    Text as YText,
    XmlElement as YXmlElement,
    XmlFragment as YXmlFragment,
    XmlText as YXmlText,
    applyUpdate,
    decodeStateVector,
    encodeStateAsUpdate,
    encodeStateVector,
    mergeUpdates,
    parseUpdateMeta,
    snapshot,
    snapshotContainsUpdate,
} from "yjs";
import { getYjsShare, hydrateTopLevel } from "../schema/hydrate";
import type { InferYjsJson, InferYjsStorage } from "../schema/ySchema";
import type { YjsSchema } from "./YjsSchema";

const MERGE_INTERVAL_MS = 1_000;
const PLUV_ID_FIELD = "__$pluv";

const clocksFromVector = (
    clocks: Iterable<readonly [unknown, number]>,
): readonly (readonly [string, number])[] =>
    [...clocks]
        .map(([id, clock]) => [String(id), clock] as const)
        // oxlint-disable-next-line unicorn/no-array-sort -- the map already returned a new array
        .sort((left, right) => (left[0] < right[0] ? -1 : left[0] > right[0] ? 1 : 0));

export interface CrdtYjsDocParams<TSchema extends YjsSchema = YjsSchema> {
    /** Yjs garbage-collects deleted content. Leave this off when deleted content still needs to be inverted. */
    gc?: boolean;
    /** Build the schema shares and seed them. An empty document skips that. */
    hydrate?: boolean;
    schema: TSchema;
    seed?: Record<string, unknown>;
}

export class CrdtYjsDoc<TSchema extends YjsSchema = YjsSchema> implements CrdtDocLike<
    YDoc,
    InferYjsStorage<TSchema>,
    InferYjsJson<TSchema>
> {
    public value: YDoc;

    #_schema: TSchema;
    #_storage: InferYjsStorage<TSchema>;
    #_undoManager: UndoManager | null = null;

    constructor(params: CrdtYjsDocParams<TSchema>) {
        const { gc = true, hydrate = false, schema, seed } = params;

        this.#_schema = schema;
        this.value = new YDoc({ gc });

        if (hydrate) {
            this.#_storage = hydrateTopLevel(this.value, schema, seed) as InferYjsStorage<TSchema>;
            if (Object.keys(schema.shape).length) this.#_setPluvId();
        } else {
            this.#_storage = {} as InferYjsStorage<TSchema>;
        }
    }

    public applyEncodedState(params: DocApplyEncodedStateParams): this {
        const { origin, update } = params;

        if (update === null || typeof update === "undefined") return this;

        const uint8Update = typeof update === "string" ? toUint8Array(update) : update;

        applyUpdate(this.value, uint8Update, origin);

        return this;
    }

    public batchApplyEncodedState(params: DocBatchApplyEncodedStateParams): this {
        const { origin } = params;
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

        const merged = mergeUpdates(filtered);

        return this.applyEncodedState({ origin, update: merged });
    }

    public captureUpdate(fn: () => void): string | null {
        const updates: Uint8Array[] = [];
        const onUpdate = (update: Uint8Array) => {
            updates.push(update);
        };

        this.value.on("update", onUpdate);

        try {
            fn();
        } finally {
            this.value.off("update", onUpdate);
        }

        const [first] = updates;

        if (!first) return null;

        const update =
            updates.length === 1 ? fromUint8Array(first) : fromUint8Array(mergeUpdates(updates));

        return update === "" ? null : update;
    }

    public captureDown(update: string): string {
        if (!update) throw new Error("Could not capture a compensating storage update.");

        // Copy the before state, apply `update`, undo that apply, then export
        // the difference. This document stays unchanged.
        const copy = new YDoc({ gc: false });

        try {
            applyUpdate(copy, toUint8Array(this.getEncodedState()));

            const before = encodeStateVector(copy);
            const undo = new UndoManager(copy, {
                captureTimeout: 0,
                captureTransaction: () => true,
            });

            try {
                applyUpdate(copy, toUint8Array(update));

                if (!undo.canUndo()) {
                    throw new Error("Could not capture a compensating storage update.");
                }

                undo.undo();

                const down = fromUint8Array(encodeStateAsUpdate(copy, before));
                const emptyDoc = new YDoc();

                try {
                    const empty = fromUint8Array(encodeStateAsUpdate(emptyDoc));

                    if (!down || down === empty) {
                        throw new Error("Could not capture a compensating storage update.");
                    }

                    return down;
                } finally {
                    emptyDoc.destroy();
                }
            } finally {
                undo.destroy();
            }
        } finally {
            copy.destroy();
        }
    }

    public canRedo(): boolean {
        return !!this.#_undoManager?.canRedo();
    }

    public canUndo(): boolean {
        return !!this.#_undoManager?.canUndo();
    }

    public destroy(): void {
        this.#_undoManager?.destroy();
        this.value.destroy();
    }

    public get(key?: undefined): InferYjsStorage<TSchema>;
    public get<TKey extends keyof InferYjsStorage<TSchema>>(
        type: TKey,
    ): InferYjsStorage<TSchema>[TKey];
    public get<TKey extends keyof InferYjsStorage<TSchema>>(
        type?: TKey,
    ): InferYjsStorage<TSchema> | InferYjsStorage<TSchema>[TKey] {
        if (typeof type === "undefined") return this.#_storage;

        return this.#_storage[type as TKey];
    }

    public encodeDiff(stateVector: string): string {
        if (!stateVector) return this.getEncodedState();

        // encodeStateAsUpdate decodes the vector itself.
        return fromUint8Array(encodeStateAsUpdate(this.value, toUint8Array(stateVector)));
    }

    public getEncodedState(): string {
        return fromUint8Array(encodeStateAsUpdate(this.value));
    }

    public getStateVector(): string {
        return fromUint8Array(encodeStateVector(this.value));
    }

    public readStateVersion(encoded: string): readonly (readonly [string, number])[] {
        return clocksFromVector(encoded ? decodeStateVector(toUint8Array(encoded)) : new Map());
    }

    public readUpdateVersion(update: string): readonly (readonly [string, number])[] {
        if (!update) return [];

        // `to` is the clock after these bytes. The state vector of an update drops
        // that clock when the bytes depend on an earlier change from the same client.
        return clocksFromVector(parseUpdateMeta(toUint8Array(update)).to);
    }

    public containsUpdate(update: string): boolean {
        if (!update) return true;

        // Deletes live in the snapshot, not the state vector. The update is contained
        // when merging its deletes leaves that snapshot unchanged.
        return snapshotContainsUpdate(snapshot(this.value), toUint8Array(update));
    }

    public hasPending(): boolean {
        if (!this.canDetectPending()) return true;

        return this.value.store.pendingStructs !== null || this.value.store.pendingDs !== null;
    }

    /**
     * @description Yjs keeps updates that could not be applied on `store.pendingStructs`
     * and `store.pendingDs`. A missing field means this check cannot tell.
     */
    public canDetectPending(): boolean {
        const store = this.value.store;

        return !!store && "pendingStructs" in store && "pendingDs" in store;
    }

    public isDirty(): boolean {
        return !!this.value.store.clients.size;
    }

    public isEmpty(): boolean {
        return !this.value.share.size;
    }

    public rebuildStorage(): this {
        const isBuilt = !!Object.keys(this.#_storage).length;

        if (isBuilt) {
            console.warn("Attempted to rebuild storage multiple times");
            return this;
        }

        this.#_storage = Object.entries(this.#_schema.shape).reduce((acc, [key, node]) => {
            Object.assign(acc, { [key]: getYjsShare(this.value, key, node.kind) });
            return acc;
        }, {} as InferYjsStorage<TSchema>);

        return this.track();
    }

    public redo(): this {
        this.#_undoManager?.redo();

        return this;
    }

    public subscribe(
        listener: (
            params: DocSubscribeCallbackParams<
                YDoc,
                InferYjsStorage<TSchema>,
                InferYjsJson<TSchema>
            >,
        ) => void,
    ): () => void {
        const fn = (update: Uint8Array, origin: any, _doc: YDoc) => {
            listener({
                doc: this,
                local: origin === null || typeof origin === "undefined",
                origin: origin ? String(origin) : null,
                update: fromUint8Array(update),
            });
        };

        this.value.on("update", fn);

        return () => {
            this.value.off("update", fn);
        };
    }

    public track(): this {
        if (this.#_undoManager) this.#_undoManager.destroy();

        const sharedTypes = Object.values(this.#_storage).reduce<AbstractType<any>[]>(
            (acc, type) => {
                if (
                    type instanceof YArray ||
                    type instanceof YMap ||
                    type instanceof YText ||
                    type instanceof YXmlElement ||
                    type instanceof YXmlFragment ||
                    type instanceof YXmlText
                ) {
                    acc.push(type);
                }

                return acc;
            },
            [],
        );

        if (!sharedTypes.length) {
            this.#_undoManager?.destroy();
            this.#_undoManager = null;

            return this;
        }

        this.#_undoManager = new UndoManager(sharedTypes, { captureTimeout: MERGE_INTERVAL_MS });

        return this;
    }

    public transact(fn: () => void): this {
        this.value.transact(fn);

        return this;
    }

    public toJson(): InferYjsJson<TSchema>;
    public toJson<TKey extends keyof InferYjsJson<TSchema>>(
        type: TKey,
    ): InferYjsJson<TSchema>[TKey];
    public toJson<TKey extends keyof InferYjsJson<TSchema>>(type?: TKey) {
        if (typeof type === "string") {
            const shared = this.#_storage[type];

            if (shared && typeof (shared as { toJSON?: () => unknown }).toJSON === "function") {
                return (shared as { toJSON: () => unknown }).toJSON();
            }

            const fromDoc = this.value.share.get(type);

            return (this.#_toJsonFromShare(type, fromDoc) ?? null) as InferYjsJson<TSchema>[TKey];
        }

        return this.#_toJsonFromDoc();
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

    #_toJsonFromDoc(): InferYjsJson<TSchema> {
        const json = {} as InferYjsJson<TSchema>;

        this.value.share.forEach((sharedType, key) => {
            if (key === PLUV_ID_FIELD) return;

            Object.assign(json, { [key]: this.#_toJsonFromShare(key, sharedType) });
        });

        return json;
    }

    #_toJsonFromShare(key: string, sharedType: AbstractType<any> | undefined): unknown {
        if (!sharedType) return null;

        if (
            sharedType instanceof YXmlElement ||
            sharedType instanceof YXmlFragment ||
            sharedType instanceof YXmlText ||
            sharedType instanceof YText ||
            sharedType instanceof YArray ||
            sharedType instanceof YMap
        ) {
            return sharedType.toJSON();
        }

        const start = (
            sharedType as AbstractType<any> & {
                _start?: { content?: object } | null;
                _map?: Map<string, unknown>;
            }
        )._start;
        const map = (
            sharedType as AbstractType<any> & {
                _map?: Map<string, unknown>;
            }
        )._map;
        const content = start?.content ?? null;

        if (
            content instanceof ContentString ||
            content instanceof ContentEmbed ||
            content instanceof ContentFormat
        ) {
            return this.value.getText(key).toJSON();
        }

        if (map && map.size > 0 && start) {
            return this.value.getXmlElement(key).toJSON();
        }

        if (start) {
            return this.value.getArray(key).toJSON();
        }

        if (map && map.size > 0) {
            return this.value.getMap(key).toJSON();
        }

        return {};
    }
}
