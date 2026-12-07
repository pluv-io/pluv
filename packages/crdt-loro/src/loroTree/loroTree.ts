import { LoroTree } from "loro-crdt";

export const loroTree = <T extends Record<string, unknown>>() => {
    return new LoroTree<T>();
};
