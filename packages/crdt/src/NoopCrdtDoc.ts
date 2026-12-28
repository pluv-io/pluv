import {
    CrdtDocLike,
    DocApplyEncodedStateParams,
    DocBatchApplyEncodedStateParams,
    DocSubscribeCallbackParams,
} from "@pluv/types";

export class NoopCrdtDoc implements CrdtDocLike<any, {}, {}> {
    public value: any = null;

    public applyEncodedState(_params: DocApplyEncodedStateParams): this {
        return this;
    }

    public batchApplyEncodedState(_params: DocBatchApplyEncodedStateParams): this {
        return this;
    }

    public captureUpdate(fn: () => void): string | null {
        fn();

        return null;
    }

    public canRedo(): boolean {
        return false;
    }

    public canUndo(): boolean {
        return false;
    }

    public destroy(): void {
        return;
    }

    public get(key?: undefined): {};
    public get<TKey extends never>(key: TKey): {}[TKey];
    public get(key?: string): {} | undefined {
        return typeof key === "string" ? undefined : {};
    }

    public encodeDiff(_stateVector: string): string {
        return "";
    }

    public encodeDiffRange(_from: string, _to: string): string | null {
        return null;
    }

    public getEncodedState(): string {
        return "";
    }

    public getStateVector(): string {
        return "";
    }

    public readStateVersion(_encoded: string): readonly (readonly [string, number])[] {
        return [];
    }

    public readUpdateVersion(_update: string): readonly (readonly [string, number])[] {
        return [];
    }

    public readUpdateSpan(_update: string): {
        start: readonly (readonly [string, number])[];
        end: readonly (readonly [string, number])[];
    } {
        return { start: [], end: [] };
    }

    public containsUpdate(_update: string): boolean {
        return true;
    }

    public hasPending(): boolean {
        return false;
    }

    public canDetectPending(): boolean {
        return true;
    }

    public isDirty(): boolean {
        return false;
    }

    public isEmpty(): boolean {
        return true;
    }

    public rebuildStorage(): this {
        return this;
    }

    public redo(): this {
        return this;
    }

    public subscribe(
        _listener: (params: DocSubscribeCallbackParams<any, {}, {}>) => void,
    ): () => void {
        return () => undefined;
    }

    public toJson(): any {
        return {};
    }

    public track(): this {
        return this;
    }

    public transact(fn: () => void, _origin?: string): this {
        fn();

        return this;
    }

    public undo(): this {
        return this;
    }
}
