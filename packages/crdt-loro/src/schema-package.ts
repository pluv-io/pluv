import { json } from "@pluv/crdt/schema";
import {
    loroCounter,
    loroList,
    loroMap,
    loroMovableList,
    loroText,
    loroTree,
} from "./schema/nodes";
import { isLoroSchema, schema } from "./schema/lSchema";
import type {
    LoroSchemaList,
    LoroSchemaMap,
    LoroSchemaMovableList,
    LoroSchemaText,
    LoroSchemaTree,
} from "./schema/types";
import type { InferLoroJson, InferLoroSeed, InferLoroStorage } from "./schema/lSchema";

export const l = {
    schema,
    loroCounter,
    loroList,
    loroMap,
    loroMovableList,
    loroText,
    loroTree,
};

export { json, isLoroSchema };
export type {
    InferLoroJson,
    InferLoroSeed,
    InferLoroStorage,
    LoroSchemaList,
    LoroSchemaMap,
    LoroSchemaMovableList,
    LoroSchemaText,
    LoroSchemaTree,
};
