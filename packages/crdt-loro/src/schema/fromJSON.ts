import {
    CrdtSchemaError,
    fromJSON as fromJsonSchema,
    isLoroCrdtKind,
    type AnySchemaNode,
    type SchemaAst,
} from "@pluv/crdt";
import { json } from "@pluv/crdt/schema";
import { loroCounter, loroList, loroMap, loroMovableList, loroText, loroTree } from "./nodes";

const fromJSONShape = (shape: Record<string, SchemaAst>): Record<string, AnySchemaNode> => {
    return Object.entries(shape).reduce<Record<string, AnySchemaNode>>((acc, [key, value]) => {
        acc[key] = fromJSON(value);
        return acc;
    }, {});
};

export const fromJSON = (ast: SchemaAst): AnySchemaNode => {
    switch (ast.kind) {
        case "loroList":
            return loroList(fromJSON(ast.item as SchemaAst));
        case "loroMap": {
            if (ast.shape) {
                return loroMap(fromJSONShape(ast.shape as Record<string, SchemaAst>));
            }

            const dictionary = fromJSON(ast.value as SchemaAst);

            if (dictionary.kind !== "record") {
                throw new CrdtSchemaError(
                    "loroMap schema must use json.record(...) or an object shape",
                );
            }

            return loroMap(dictionary as never);
        }
        case "loroText":
            return loroText();
        case "loroMovableList":
            return loroMovableList(fromJSON(ast.item as SchemaAst));
        case "loroCounter":
            return loroCounter();
        case "loroTree":
            return loroTree();
        case "record":
            return json.record(fromJSON(ast.value as SchemaAst));
        case "array":
            return json.array(fromJSON(ast.item as SchemaAst));
        case "object":
            return json.object(fromJSONShape((ast.shape as Record<string, SchemaAst>) ?? {}));
        case "$union":
            return json.$union(
                (ast.options as SchemaAst[]).map(fromJSON) as unknown as readonly AnySchemaNode[],
            );
        case "$intersection":
            return json.$intersection(
                (ast.options as SchemaAst[]).map(fromJSON) as unknown as readonly AnySchemaNode[],
            );
        case "$discriminatedUnion":
            return json.$discriminatedUnion(
                ast.discriminator as string,
                (ast.options as SchemaAst[]).map(fromJSON) as unknown as readonly AnySchemaNode[],
            );
        case "$optional":
            return json.$optional(fromJSON(ast.inner as SchemaAst));
        default:
            if (isLoroCrdtKind(ast.kind)) {
                throw new CrdtSchemaError(`Unhandled Loro schema kind "${ast.kind}"`);
            }

            return fromJsonSchema(ast);
    }
};
