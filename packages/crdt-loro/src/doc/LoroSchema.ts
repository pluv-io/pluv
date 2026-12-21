import {
    AbstractCrdtDocFactory,
    createSchemaNode,
    type AnySchemaNode,
    type InferShapeJson,
    type InferShapeSeed,
    type InferShapeStorage,
} from "@pluv/crdt";
import type { LoroDoc } from "loro-crdt";
import { CrdtLoroDoc } from "./CrdtLoroDoc";

/** How `getEncodedState` serializes the document for persistence. */
export type LoroEncodedStateMode = "snapshot" | "shallow-snapshot";

export type LoroEncodedStateSettings = {
    mode: LoroEncodedStateMode;
};

export type LoroSchemaOptions<TShape extends Record<string, AnySchemaNode>> = {
    encodedState?: LoroEncodedStateSettings;
    seed?: InferShapeSeed<TShape>;
    shape: TShape;
};

export class LoroSchema<
    TShape extends Record<string, AnySchemaNode> = Record<string, AnySchemaNode>,
> extends AbstractCrdtDocFactory<
    LoroDoc,
    InferShapeStorage<TShape>,
    InferShapeJson<TShape>,
    InferShapeSeed<TShape>
> {
    public readonly kind = "loro.doc" as const;
    public readonly shape: TShape;
    public readonly _seed?: InferShapeSeed<TShape>;
    /** `shallow-snapshot` drops oplog before the current frontiers. Use only when history lives elsewhere. */
    public readonly encodedState: LoroEncodedStateSettings;

    constructor(options: LoroSchemaOptions<TShape>) {
        super();

        this.shape = options.shape;
        this._seed = options.seed;
        this.encodedState = options.encodedState ?? { mode: "snapshot" };
    }

    public fullEncodedState(): LoroSchema<TShape> {
        return new LoroSchema<TShape>({
            encodedState: { mode: "snapshot" },
            seed: this._seed,
            shape: this.shape,
        });
    }

    public shallowEncodedState(): LoroSchema<TShape> {
        return new LoroSchema<TShape>({
            encodedState: { mode: "shallow-snapshot" },
            seed: this._seed,
            shape: this.shape,
        });
    }

    public toJSON(): {
        encodedState?: LoroEncodedStateSettings;
        kind: "loro.doc";
        shape: Record<string, unknown>;
    } {
        const ast = createSchemaNode("loro.doc", { shape: this.shape }).toJSON() as {
            kind: "loro.doc";
            shape: Record<string, unknown>;
        };

        if (this.encodedState.mode === "snapshot") return ast;

        return { ...ast, encodedState: this.encodedState };
    }

    public getEmpty(): CrdtLoroDoc<LoroSchema<TShape>> {
        return new CrdtLoroDoc<LoroSchema<TShape>>(this);
    }

    public getFactory(seed?: InferShapeSeed<TShape>): LoroSchema<TShape> {
        return new LoroSchema<TShape>({
            encodedState: this.encodedState,
            seed: seed ?? this._seed,
            shape: this.shape,
        });
    }

    public getInitialized(seed?: InferShapeSeed<TShape>): CrdtLoroDoc<LoroSchema<TShape>> {
        return new CrdtLoroDoc<LoroSchema<TShape>>(
            this,
            (seed ?? this._seed) as Record<string, unknown> | undefined,
            true,
        );
    }
}
