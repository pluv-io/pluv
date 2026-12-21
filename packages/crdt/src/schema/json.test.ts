import { describe, expect, it } from "vitest";
import { CrdtSchemaError } from "./error";
import { fromJSON, json } from "./json";
import { validateJson } from "./validate";

describe("json DSL", () => {
    it("round-trips JSON schema nodes through toJSON/fromJSON", () => {
        const Message = json.object({
            message: json.string(),
            name: json.string(),
            tags: json.array(json.string()),
            count: json.$optional(json.number()),
        });

        const restored = fromJSON(Message.toJSON());

        expect(restored.toJSON()).toEqual(Message.toJSON());
        expect(Message.toJSON()).toMatchObject({
            kind: "object",
            shape: {
                message: { kind: "string" },
                tags: { kind: "array", item: { kind: "string" } },
                count: { kind: "$optional", inner: { kind: "number" } },
            },
        });
    });

    it("serializes combinators with a $ prefix on kind", () => {
        const node = json.$union([json.string(), json.number()]);

        expect(node.toJSON()).toEqual({
            kind: "$union",
            options: [{ kind: "string" }, { kind: "number" }],
        });
        expect(fromJSON(node.toJSON()).toJSON()).toEqual(node.toJSON());
    });

    it("validates objects and rejects extra keys", () => {
        const node = json.object({ name: json.string() });

        expect(validateJson(node, { name: "ada" })).toBe(true);
        expect(validateJson(node, { name: "ada", extra: true })).toBe(false);
        expect(validateJson(node, { name: 1 })).toBe(false);
    });

    it("intersects JSON objects", () => {
        const node = json.$intersection([
            json.object({ a: json.string() }),
            json.object({ b: json.number() }),
        ]);

        expect(validateJson(node, { a: "x", b: 1 })).toBe(true);
        expect(validateJson(node, { a: "x" })).toBe(false);
        expect(node.toJSON().kind).toBe("$intersection");
    });

    it("rejects $intersection of non-objects", () => {
        expect(() => json.$intersection([json.string(), json.number()])).toThrow(CrdtSchemaError);
        expect(() =>
            json.$intersection([json.array(json.string()), json.object({ a: json.string() })]),
        ).toThrow(CrdtSchemaError);
    });

    it("rejects nested $optional and short $union", () => {
        expect(() => json.$optional(json.$optional(json.string()))).toThrow(CrdtSchemaError);
        expect(() => json.$union([json.string()])).toThrow(CrdtSchemaError);
    });

    it("rejects empty or duplicate enums", () => {
        expect(() => json.enum([])).toThrow(CrdtSchemaError);
        expect(() => json.enum(["a", "a"])).toThrow(CrdtSchemaError);
    });

    it("accepts CRDT nodes as json.record values", () => {
        const node = json.record({
            kind: "loroText",
            toJSON: () => ({ kind: "loroText" }),
        } as never);

        expect(node.toJSON()).toEqual({
            kind: "record",
            value: { kind: "loroText" },
        });
        expect(() =>
            json.object({
                chats: node,
            }),
        ).toThrow(CrdtSchemaError);
        expect(() =>
            fromJSON({
                kind: "record",
                value: { kind: "loroText" },
            }),
        ).toThrow(CrdtSchemaError);
    });
});
