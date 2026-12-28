import type { IsAny, Maybe } from "../general";

export interface CrdtDocFactory<
    TDoc extends any = any,
    TStorage extends Record<string, any> = Record<string, any>,
    TJson extends Record<string, any> = any,
    TSeed extends Record<string, any> = any,
> {
    getEmpty(): CrdtDocLike<TDoc, TStorage, TJson>;
    getFactory(seed?: TSeed): CrdtDocFactory<TDoc, TStorage, TJson, TSeed>;
    getInitialized(seed?: TSeed): CrdtDocLike<TDoc, TStorage, TJson>;
    isEmpty(initialStorage: Maybe<string>): boolean;
}

export type CrdtLibraryKind = "loro" | "noop" | "yjs";

export interface CrdtLibraryType<
    TDoc extends CrdtDocFactory<any, any, any, any> = CrdtDocFactory<any, any>,
> {
    doc: (value?: any) => TDoc;
    kind: CrdtLibraryKind;
}

/** True when `TCrdt` is a real CRDT library (`yjs` / `loro`), not the noop default. */
export type HasCrdtLibrary<TCrdt> = [TCrdt] extends [never]
    ? false
    : IsAny<TCrdt> extends true
      ? false
      : [TCrdt] extends [{ kind: "loro" | "yjs" }]
        ? true
        : false;

/** True when `TStorage` is a real doc schema/factory (`y.doc` / `loro.doc`), not the noop default. */
export type HasStorage<TStorage> = [TStorage] extends [never]
    ? false
    : [TStorage] extends [undefined]
      ? false
      : IsAny<TStorage> extends true
        ? false
        : [TStorage] extends [{ kind: "loro.doc" | "y.doc"; getEmpty: (...args: any[]) => any }]
          ? true
          : false;

export interface DocApplyEncodedStateParams {
    origin?: string;
    update?: Maybe<string | Uint8Array>;
}

export interface DocBatchApplyEncodedStateParams {
    origin?: string;
    updates?: Maybe<readonly Maybe<string | Uint8Array>[]>;
}

export interface DocSubscribeCallbackParams<
    TDoc extends any = any,
    TStorage extends Record<string, any> = Record<string, any>,
    TJson extends Record<string, any> = any,
> {
    doc: CrdtDocLike<TDoc, TStorage, TJson>;
    local: boolean;
    origin?: string | null;
    update: string;
}

export interface CrdtDocLike<
    TDoc extends any = any,
    TStorage extends Record<string, any> = Record<string, any>,
    TJson extends Record<string, any> = any,
> {
    value: TDoc;

    applyEncodedState(params: DocApplyEncodedStateParams): this;
    batchApplyEncodedState(params: DocBatchApplyEncodedStateParams): this;
    canRedo(): boolean;
    canUndo(): boolean;
    destroy(): void;
    get(key?: undefined): TStorage;
    get<TKey extends keyof TStorage>(key: TKey): TStorage[TKey];
    /**
     * @description Run `fn` and return only the changes it made. Returns `null` when `fn`
     * does not change the document.
     */
    captureUpdate(fn: () => void): string | null;
    /**
     * @description The changes this document has that another copy is missing.
     * `stateVector` is that copy's `getStateVector()` result. An empty string means the
     * other copy has nothing, so this returns every change.
     */
    encodeDiff(stateVector: string): string;
    /**
     * @description Operations in `(from, to]`, or `null` when that window is empty.
     * `from` and `to` are `getStateVector()` values this document passed through.
     * `seq` only picks the cutoff edit: `from` is the replay so far, and `to` is that
     * vector with the cutoff edit's start clocks written in. Load this document from
     * a later snapshot.
     */
    encodeDiffRange(from: string, to: string): string | null;
    getEncodedState(): string;
    /**
     * @description Gets which changes this document already contains. Another copy passes
     * the result to `encodeDiff` to learn what it is missing.
     */
    getStateVector(): string;
    /**
     * @description Clocks in a `getStateVector()` value. Each clock is the next
     * change that client would write.
     */
    readStateVersion(encoded: string): readonly (readonly [string, number])[];
    /**
     * @description Clocks carried by an update. Computed once, when those bytes arrive.
     */
    readUpdateVersion(update: string): readonly (readonly [string, number])[];
    /**
     * @description Clocks an update covers. `end` matches `readUpdateVersion`. `start`
     * is the clock this update begins at, for the clients it contains.
     */
    readUpdateSpan(update: string): {
        start: readonly (readonly [string, number])[];
        end: readonly (readonly [string, number])[];
    };
    /**
     * @description Whether this document already contains `update`, including deletes.
     * The clocks already say it is covered.
     */
    containsUpdate(update: string): boolean;
    /**
     * @description Whether a received change is waiting because an earlier change has not
     * arrived yet.
     */
    hasPending(): boolean;
    /**
     * @description Whether `hasPending()` can tell that a change is waiting. When this is
     * false, ask for the whole document instead of a diff.
     */
    canDetectPending(): boolean;
    /**
     * @description Whether the document has ever received an operation. Not the inverse of
     * `isEmpty()`: a document whose content was deleted is still dirty.
     */
    isDirty(): boolean;
    isEmpty(): boolean;
    rebuildStorage(reference?: TStorage): this;
    redo(): this;
    subscribe(
        listener: (params: DocSubscribeCallbackParams<TDoc, TStorage, TJson>) => void,
    ): () => void;
    toJson(): TJson;
    toJson<TKey extends keyof TJson>(type: TKey): TJson[TKey];
    track(): this;
    transact(fn: () => void, origin?: string): this;
    undo(): this;
}
