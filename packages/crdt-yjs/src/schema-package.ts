import { json } from "@pluv/crdt/schema";
import { yArray, yMap, yText, yXmlElement, yXmlFragment, yXmlText } from "./schema/nodes";
import { isYjsSchema, schema } from "./schema/ySchema";
import type { YjsSchemaArray, YjsSchemaMap, YjsSchemaText } from "./schema/types";
import type { InferYjsJson, InferYjsSeed, InferYjsStorage } from "./schema/ySchema";

export const y = {
    schema,
    yArray,
    yMap,
    yText,
    yXmlElement,
    yXmlFragment,
    yXmlText,
};

export { json, isYjsSchema };
export type {
    InferYjsJson,
    InferYjsSeed,
    InferYjsStorage,
    YjsSchemaArray,
    YjsSchemaMap,
    YjsSchemaText,
};
