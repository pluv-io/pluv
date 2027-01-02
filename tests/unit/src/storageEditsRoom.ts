import { json } from "@pluv/crdt/schema";
import { y } from "@pluv/crdt-yjs/schema";
import {
    applyUpdate,
    Doc as YDoc,
    encodeStateAsUpdate,
    encodeStateVector,
    parseUpdateMeta,
} from "yjs";
import { z } from "zod";
import { TestSocket } from "./__utils__";

export const presence = z.object({
    selectionId: z.string().nullable(),
});

export const storage = y.schema({
    messages: y.yArray(json.string()),
});

export type Edit = {
    input?: {
        omittedKeys?: readonly string[];
        isTooLarge?: boolean;
        isTruncated?: boolean;
        value?: Record<string, unknown> | null;
    };
    down?: string;
    kind: "base" | "edit";
    operator?: { id: string } | null;
    procedure?: string | null;
    seq: number;
    stateVector?: string;
    update: string;
    user?: { id: string } | null;
    version?: readonly (readonly [string, number])[];
};

export const endClocks = (update: string): (readonly [string, number])[] =>
    [...parseUpdateMeta(Buffer.from(update, "base64")).to.entries()]
        .map(([id, clock]) => [String(id), clock] as const)
        .toSorted((left, right) => (left[0] < right[0] ? -1 : left[0] > right[0] ? 1 : 0));

export const savedDocument = (): string => {
    const doc = storage.getInitialized({ messages: ["saved"] });
    const update = doc.getEncodedState();

    doc.destroy();

    return update;
};

export const messagesFrom = (updates: readonly string[]): string[] => {
    const doc = new YDoc();

    for (const update of updates) {
        applyUpdate(doc, Buffer.from(update, "base64"));
    }

    const messages = doc.getArray("messages").toJSON() as string[];

    doc.destroy();

    return messages;
};

export const incremental = (write: (doc: YDoc) => void): string => {
    const doc = new YDoc();
    const before = encodeStateVector(doc);

    write(doc);

    const update = Buffer.from(encodeStateAsUpdate(doc, before)).toString("base64");

    doc.destroy();

    return update;
};

export const send = async (
    room: { onMessage: (socket: TestSocket) => (event: { data: string }) => Promise<void> },
    socket: TestSocket,
    type: string,
    data: unknown,
): Promise<void> => {
    await room.onMessage(socket)({ data: JSON.stringify({ type, data }) });
};

export const initialize = async (
    room: { onMessage: (socket: TestSocket) => (event: { data: string }) => Promise<void> },
    socket: TestSocket,
    update: string | null = null,
): Promise<void> => {
    await send(room, socket, "$initializeSession", {
        presence: { selectionId: null },
        update,
    });
};
