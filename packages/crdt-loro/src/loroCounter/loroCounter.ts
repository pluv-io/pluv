import { LoroCounter } from "loro-crdt";

export const loroCounter = (): LoroCounter => {
    return new LoroCounter();
};
