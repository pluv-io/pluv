import * as encoding from "lib0/encoding";
import { UpdateEncoderV1 } from "yjs";
import type { ContentRun, DeletedRun } from "./types";

/**
 * Yjs has no public way to encode part of a document, so this writes the bytes.
 *
 * An update is one block per client, highest client id first, then the delete
 * set in that same order. A block is the client id, the clock of its first
 * item, and then each item.
 */

type ClientBlock = { count: number; bytes: Uint8Array };

/** Yjs reads clients from the highest id to the lowest. */
const highestClientFirst = (clientIds: Iterable<number>): number[] =>
    [...clientIds].toSorted((left, right) => right - left);

const groupByClient = (items: ContentRun[]): Map<number, ContentRun[]> => {
    const groups = new Map<number, ContentRun[]>();

    for (const item of items) {
        const group = groups.get(item.id.client) ?? [];

        group.push(item);
        groups.set(item.id.client, group);
    }

    return groups;
};

const writeClientBlock = (client: number, items: ContentRun[]): ClientBlock => {
    const block = new UpdateEncoderV1();

    block.writeClient(client);
    encoding.writeVarUint(block.restEncoder, items[0]?.id.clock ?? 0);

    for (const item of items) item.write(block, 0);

    return { count: items.length, bytes: encoding.toUint8Array(block.restEncoder) };
};

const writeDeleteSet = (encoder: UpdateEncoderV1, byClient: Map<number, DeletedRun[]>) => {
    const clients = highestClientFirst(byClient.keys());

    encoding.writeVarUint(encoder.restEncoder, clients.length);

    for (const client of clients) {
        const ranges = byClient.get(client) ?? [];

        encoder.resetDsCurVal();
        encoding.writeVarUint(encoder.restEncoder, client);
        encoding.writeVarUint(encoder.restEncoder, ranges.length);

        for (const range of ranges) {
            encoder.writeDsClock(range.clock);
            encoder.writeDsLen(range.len);
        }
    }
};

const writeBlocks = (blocks: ClientBlock[], deletes: Map<number, DeletedRun[]>): Uint8Array => {
    const encoder = new UpdateEncoderV1();

    encoding.writeVarUint(encoder.restEncoder, blocks.length);

    for (const block of blocks) {
        encoding.writeVarUint(encoder.restEncoder, block.count);
        encoding.writeUint8Array(encoder.restEncoder, block.bytes);
    }

    writeDeleteSet(encoder, deletes);

    return encoder.toUint8Array();
};

export const writeUpdate = (
    items: ContentRun[],
    deletes: Map<number, DeletedRun[]>,
): Uint8Array => {
    const byClient = groupByClient(items);
    const blocks = highestClientFirst(byClient.keys()).map((client) =>
        writeClientBlock(client, byClient.get(client) ?? []),
    );

    return writeBlocks(blocks, deletes);
};
