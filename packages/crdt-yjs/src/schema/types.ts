import type {
    Array as YArray,
    Map as YMap,
    Text as YText,
    Transaction,
    YArrayEvent,
    YMapEvent,
} from "yjs";

interface YjsSchemaArrayEvent<TItem, TJson = TItem> extends YArrayEvent<TItem> {
    target: YjsSchemaArray<TItem, TJson>;
}

export interface YjsSchemaArray<TItem, TJson = TItem> extends YArray<TItem> {
    insert(index: number, content: Array<TItem>): void;
    push(content: Array<TItem>): void;
    unshift(content: Array<TItem>): void;
    get(index: number): TItem;
    toArray(): Array<TItem>;
    slice(start?: number, end?: number): Array<TItem>;
    toJSON(): Array<TJson>;
    clone(): YjsSchemaArray<TItem, TJson>;
    map<M>(f: (item: TItem, index: number, array: YjsSchemaArray<TItem, TJson>) => M): M[];
    forEach(f: (item: TItem, index: number, array: YjsSchemaArray<TItem, TJson>) => void): void;
    observe(f: (event: YjsSchemaArrayEvent<TItem, TJson>, transaction: Transaction) => void): void;
    unobserve(
        f: (event: YjsSchemaArrayEvent<TItem, TJson>, transaction: Transaction) => void,
    ): void;
}

interface YjsSchemaMapEvent<TValue, TJson = TValue> extends YMapEvent<TValue> {
    target: YjsSchemaMap<TValue, TJson>;
}

interface YjsSchemaMapBase<TValue, TJson = TValue> extends YMap<TValue> {
    get(key: string): TValue | undefined;
    toJSON(): { [key: string]: TJson };
    clone(): YjsSchemaMap<TValue, TJson>;
    forEach(f: (value: TValue, key: string, map: YjsSchemaMap<TValue, TJson>) => void): void;
    observe(f: (event: YjsSchemaMapEvent<TValue, TJson>, transaction: Transaction) => void): void;
    unobserve(f: (event: YjsSchemaMapEvent<TValue, TJson>, transaction: Transaction) => void): void;
}

export type YjsSchemaMap<TValue, TJson = TValue> = YjsSchemaMapBase<TValue, TJson> & {
    set(key: string, value: TValue): TValue;
};

export interface YjsSchemaText extends YText {
    toJSON(): string;
}
