import type { UpdateEncoderV1 } from "yjs";

/** Client id → how many runs that client has written. A missing client is at zero. */
export type ClientClocks = Map<number, number>;

/**
 * One run of content from a single client, starting at `id.clock`.
 * Text stores its characters on `content.str`. A deleted run stores its size
 * on `content.len`. A garbage-collected item has no content, only `length`.
 */
export type ContentRun = {
    id: { client: number; clock: number };
    length: number;
    content?: { str?: string; len?: number; splice?: (offset: number) => unknown };
    write: (encoder: UpdateEncoderV1, offset: number) => void;
};

/** A run of clocks whose content was deleted. The clock belongs to the content. */
export type DeletedRun = { clock: number; len: number };
