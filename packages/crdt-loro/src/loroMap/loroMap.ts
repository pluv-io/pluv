import type { Container } from "loro-crdt";
import { LoroMap, isContainer } from "loro-crdt";

const setOnMap = (map: LoroMap, key: string, item: unknown) => {
    if (isContainer(item as Container)) map.setContainer(key, item as Container);
    else map.set(key, item as never);
};

export function loroMap<T extends unknown>(
    value?: readonly (readonly [key: string, value: T])[],
): LoroMap<Record<string, T>>;
export function loroMap<T extends Record<string, any>>(value: T): LoroMap<T>;
export function loroMap(
    value: readonly (readonly [key: string, value: unknown])[] | Record<string, unknown> = [],
): LoroMap {
    const container = new LoroMap();

    if (Array.isArray(value)) {
        value.forEach(([key, item]) => {
            setOnMap(container, key, item);
        });
    } else {
        Object.entries(value).forEach(([key, item]) => {
            setOnMap(container, key, item);
        });
    }

    return container as LoroMap;
}
