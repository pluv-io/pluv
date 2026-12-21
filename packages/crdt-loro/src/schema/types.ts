import type { LoroList, LoroMap, LoroMovableList, LoroText, LoroTree } from "loro-crdt";

export interface LoroSchemaList<TItem, TJson = TItem> extends LoroList<TItem> {
    toJSON(): Array<TJson>;
    getAttached(): undefined | LoroSchemaList<TItem, TJson>;
}

// getAttached() and entries() stay on Loro's signatures. Narrowing them makes a
// native container fail `satisfies` this overlay. LoroMovableList.getAttached()
// is typed as LoroList, so it cannot return LoroSchemaMovableList.
export interface LoroSchemaMovableList<TItem, TJson = TItem> extends LoroMovableList<TItem> {
    toJSON(): Array<TJson>;
}

export interface LoroSchemaMap<
    T extends Record<string, unknown> = Record<string, unknown>,
    TJson extends Record<string, unknown> = T,
> extends LoroMap<T> {
    toJSON(): TJson;
    keys(): Array<keyof T & string>;
    values(): Array<T[keyof T]>;
}

export interface LoroSchemaText extends LoroText {
    toJSON(): string;
    getAttached(): undefined | LoroSchemaText;
}

export interface LoroSchemaTree extends LoroTree {
    toJSON(): unknown;
    getAttached(): undefined | LoroSchemaTree;
}
