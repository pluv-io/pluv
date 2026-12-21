import {
    CrdtSchemaError,
    isSchemaNode,
    isYjsCrdtKind,
    isLoroCrdtKind,
    type AnySchemaNode,
    type InferShapeJson,
    type InferShapeSeed,
    type InferShapeStorage,
    type SchemaAst,
} from "@pluv/crdt";
import { LoroSchema } from "../doc/LoroSchema";
import { fromJSON as fromJsonNode } from "./fromJSON";

export type InferLoroStorage<TSchema extends LoroSchema<any>> = InferShapeStorage<TSchema["shape"]>;
export type InferLoroJson<TSchema extends LoroSchema<any>> = InferShapeJson<TSchema["shape"]>;
export type InferLoroSeed<TSchema extends LoroSchema<any>> = InferShapeSeed<TSchema["shape"]>;

export const isLoroSchema = (value: unknown): value is LoroSchema => {
    return value instanceof LoroSchema;
};

export const schema = <TShape extends Record<string, AnySchemaNode>>(
    shape: TShape,
): LoroSchema<TShape> => {
    Object.entries(shape).forEach(([key, node]) => {
        if (!isSchemaNode(node)) {
            throw new CrdtSchemaError(`l.schema field "${key}" must be a schema node`);
        }

        if (isYjsCrdtKind(node.kind)) {
            throw new CrdtSchemaError(`l.schema field "${key}" cannot be a Yjs node`);
        }

        if (!isLoroCrdtKind(node.kind)) {
            throw new CrdtSchemaError(`l.schema field "${key}" must be a Loro CRDT node`);
        }
    });

    return new LoroSchema({ shape });
};

schema.fromJSON = (ast: SchemaAst): LoroSchema => {
    if (ast.kind !== "loro.doc") {
        throw new CrdtSchemaError(`Expected kind "loro.doc", received "${ast.kind}"`);
    }

    const shapeAst = (ast.shape ?? {}) as Record<string, SchemaAst>;
    const shape = Object.entries(shapeAst).reduce<Record<string, AnySchemaNode>>(
        (acc, [key, value]) => {
            acc[key] = fromJsonNode(value);
            return acc;
        },
        {},
    );

    const restored = schema(shape);
    const encodedState = ast.encodedState as { mode?: string } | undefined;

    if (encodedState?.mode === "shallow-snapshot") return restored.shallowEncodedState();

    return restored;
};
