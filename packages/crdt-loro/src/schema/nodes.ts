import {
    CrdtSchemaError,
    assertNotOptional,
    createSchemaNode,
    isSchemaNode,
    type AnySchemaNode,
    type InferNodeJson,
    type InferNodeSeed,
    type InferNodeStorage,
    type SchemaNode,
} from "@pluv/crdt";
import type { LoroCounter } from "loro-crdt";
import type {
    LoroSchemaList,
    LoroSchemaMap,
    LoroSchemaMovableList,
    LoroSchemaText,
    LoroSchemaTree,
} from "./types";

type InferMapShapeStorage<TShape extends Record<string, AnySchemaNode>> = {
    [K in keyof TShape]: InferNodeStorage<TShape[K]>;
};
type InferMapShapeJson<TShape extends Record<string, AnySchemaNode>> = {
    [K in keyof TShape]: InferNodeJson<TShape[K]>;
};
type InferMapShapeSeed<TShape extends Record<string, AnySchemaNode>> = {
    [K in keyof TShape]: InferNodeSeed<TShape[K]>;
};

type JsonRecordNode<TValue extends AnySchemaNode> = AnySchemaNode & {
    readonly kind: "record";
    readonly value: TValue;
};

export type LoroListNode<TItem extends AnySchemaNode> = SchemaNode<
    "loroList",
    LoroSchemaList<InferNodeStorage<TItem>, InferNodeJson<TItem>>,
    InferNodeJson<TItem>[],
    InferNodeSeed<TItem>[]
> & { readonly item: TItem };

export type LoroMapRecordNode<TValue extends AnySchemaNode> = SchemaNode<
    "loroMap",
    LoroSchemaMap<Record<string, InferNodeStorage<TValue>>, Record<string, InferNodeJson<TValue>>>,
    Record<string, InferNodeJson<TValue>>,
    Record<string, InferNodeSeed<TValue>>
> & { readonly value: JsonRecordNode<TValue> };

export type LoroMapShapeNode<TShape extends Record<string, AnySchemaNode>> = SchemaNode<
    "loroMap",
    LoroSchemaMap<InferMapShapeStorage<TShape>, InferMapShapeJson<TShape>>,
    InferMapShapeJson<TShape>,
    InferMapShapeSeed<TShape>
> & { readonly shape: TShape };

export type LoroMapNode<TValue extends AnySchemaNode> = LoroMapRecordNode<TValue>;

export type LoroTextNode = SchemaNode<"loroText", LoroSchemaText, string, string>;
export type LoroMovableListNode<TItem extends AnySchemaNode> = SchemaNode<
    "loroMovableList",
    LoroSchemaMovableList<InferNodeStorage<TItem>, InferNodeJson<TItem>>,
    InferNodeJson<TItem>[],
    InferNodeSeed<TItem>[]
> & { readonly item: TItem };
export type LoroCounterNode = SchemaNode<"loroCounter", LoroCounter, number, number>;
export type LoroTreeNode = SchemaNode<"loroTree", LoroSchemaTree, unknown, never>;

export const loroList = <TItem extends AnySchemaNode>(item: TItem): LoroListNode<TItem> => {
    assertNotOptional(item, "l.loroList item");

    return createSchemaNode("loroList", { item }) as LoroListNode<TItem>;
};

export function loroMap<TValue extends AnySchemaNode>(
    record: JsonRecordNode<TValue>,
): LoroMapRecordNode<TValue>;
export function loroMap<TShape extends Record<string, AnySchemaNode>>(
    shape: TShape,
): LoroMapShapeNode<TShape>;
export function loroMap(
    input: JsonRecordNode<AnySchemaNode> | Record<string, AnySchemaNode>,
): LoroMapRecordNode<AnySchemaNode> | LoroMapShapeNode<Record<string, AnySchemaNode>> {
    if (isSchemaNode(input)) {
        if (input.kind !== "record") {
            throw new CrdtSchemaError("l.loroMap expects json.record(...) or an object shape");
        }

        const value = (input as JsonRecordNode<AnySchemaNode>).value;
        assertNotOptional(value, "l.loroMap record value");

        return createSchemaNode("loroMap", {
            value: input,
        }) as LoroMapRecordNode<AnySchemaNode>;
    }

    if (typeof input !== "object" || input === null || Array.isArray(input)) {
        throw new CrdtSchemaError("l.loroMap expects json.record(...) or an object shape");
    }

    Object.entries(input).forEach(([key, field]) => {
        if (!isSchemaNode(field)) {
            throw new CrdtSchemaError(`l.loroMap field "${key}" must be a schema node`);
        }

        assertNotOptional(field, `l.loroMap field "${key}"`);
    });

    return createSchemaNode("loroMap", { shape: input }) as LoroMapShapeNode<
        Record<string, AnySchemaNode>
    >;
}

export const loroText = (): LoroTextNode => {
    return createSchemaNode("loroText", {}) as LoroTextNode;
};

export const loroMovableList = <TItem extends AnySchemaNode>(
    item: TItem,
): LoroMovableListNode<TItem> => {
    assertNotOptional(item, "l.loroMovableList item");

    return createSchemaNode("loroMovableList", { item }) as LoroMovableListNode<TItem>;
};

export const loroCounter = (): LoroCounterNode => {
    return createSchemaNode("loroCounter", {}) as LoroCounterNode;
};

export const loroTree = (): LoroTreeNode => {
    return createSchemaNode("loroTree", {}) as LoroTreeNode;
};
