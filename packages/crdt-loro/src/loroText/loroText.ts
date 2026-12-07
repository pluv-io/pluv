import { LoroText } from "loro-crdt";

export const loroText = (value: string = ""): LoroText => {
    const container = new LoroText();

    if (value) container.insert(0, value);

    return container;
};
