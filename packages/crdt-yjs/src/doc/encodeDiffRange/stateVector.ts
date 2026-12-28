import { toUint8Array } from "js-base64";
import { decodeStateVector } from "yjs";
import type { ClientClocks } from "./types";

export const readClocks = (stateVector: string): ClientClocks =>
    stateVector ? decodeStateVector(toUint8Array(stateVector)) : new Map();

export const clockOf = (clocks: ClientClocks, client: number): number => clocks.get(client) ?? 0;

/**
 * Some client wrote an item after `from` and up through `to`.
 * An empty `to` is not a destination. An empty `from` means the other copy has nothing.
 */
export const hasItemsBetween = (from: string, to: string): boolean => {
    if (!to) return false;

    const earlier = readClocks(from);
    const later = readClocks(to);

    for (const client of new Set([...earlier.keys(), ...later.keys()])) {
        if (clockOf(later, client) > clockOf(earlier, client)) return true;
    }

    return false;
};
