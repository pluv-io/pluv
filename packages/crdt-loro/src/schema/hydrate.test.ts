import { CrdtSchemaError } from "@pluv/crdt";
import { json } from "@pluv/crdt/schema";
import { LoroList, LoroMap, LoroText } from "loro-crdt";
import { describe, expect, it } from "vitest";
import { loroList, loroMap, loroText, schema } from "./index";

describe("loro schema hydrate", () => {
    it("inserts JSON leaves into loroList", () => {
        const doc = schema({
            groceries: loroList(json.string()),
        }).getInitialized({
            groceries: ["milk", "eggs"],
        });

        expect(doc.get("groceries")).toBeInstanceOf(LoroList);
        expect(doc.get("groceries").toArray()).toEqual(["milk", "eggs"]);
        expect(typeof doc.get("groceries").get(0)).toBe("string");
        expect(doc.toJson()).toEqual({ groceries: ["milk", "eggs"] });
    });

    it("wraps nested CRDT nodes instead of inserting JSON objects", () => {
        const doc = schema({
            chats: loroMap(json.record(loroText())),
            messages: loroList(
                loroMap({
                    message: json.string(),
                    name: json.string(),
                }),
            ),
        }).getInitialized({
            chats: { note: "hi" },
            messages: [{ message: "hello", name: "ada" }],
        });

        const note = doc.get("chats").get("note");
        const message = doc.get("messages").get(0);

        expect(note).toBeInstanceOf(LoroText);
        expect(note?.toString()).toBe("hi");
        expect(message).toBeInstanceOf(LoroMap);
        expect(message?.get("message")).toBe("hello");
        expect(doc.toJson()).toEqual({
            chats: { note: "hi" },
            messages: [{ message: "hello", name: "ada" }],
        });
    });

    it("hydrates $union with first-match on seed", () => {
        const doc = schema({
            mixed: loroList(json.$union([json.string(), loroMap(json.record(json.number()))])),
        }).getInitialized({
            mixed: ["hello", { n: 1 }],
        });

        expect(doc.get("mixed").get(0)).toBe("hello");
        expect(doc.get("mixed").get(1)).toBeInstanceOf(LoroMap);
        expect((doc.get("mixed").get(1) as LoroMap).get("n")).toBe(1);
    });

    it("throws on extra seed keys", () => {
        const factory = schema({
            groceries: loroList(json.string()),
        });

        expect(() =>
            factory.getInitialized({
                groceries: ["milk"],
                extra: true,
            } as never),
        ).toThrow(CrdtSchemaError);
    });

    it("rejects JSON leaves at the top level of l.schema", () => {
        expect(() => schema({ messages: json.string() })).toThrow(CrdtSchemaError);
        expect(() => json.object({ note: loroText() })).toThrow(CrdtSchemaError);
        expect(() => json.array(loroText())).toThrow(CrdtSchemaError);
    });

    it("round-trips schema through toJSON/fromJSON", () => {
        const original = schema({
            groceries: loroList(json.string()),
            note: loroText(),
            chats: loroMap(json.record(loroText())),
            messages: loroList(
                loroMap({
                    message: json.string(),
                    name: json.string(),
                }),
            ),
        });

        const restored = schema.fromJSON(original.toJSON());

        expect(restored.toJSON()).toEqual(original.toJSON());
        expect(restored.kind).toBe("loro.doc");
        expect(schema.fromJSON(original.shallowEncodedState().toJSON()).encodedState).toEqual({
            mode: "shallow-snapshot",
        });
    });

    it("rejects extra keys on a closed loroMap shape", () => {
        const factory = schema({
            message: loroMap({
                message: json.string(),
                name: json.string(),
            }),
        });

        expect(() =>
            factory.getInitialized({
                message: { message: "hello", name: "ada", extra: true },
            } as never),
        ).toThrow(CrdtSchemaError);
    });

    it("rejects missing keys on a closed loroMap shape", () => {
        const factory = schema({
            message: loroMap({
                message: json.string(),
                name: json.string(),
            }),
        });

        expect(() =>
            factory.getInitialized({
                message: { message: "hello" },
            } as never),
        ).toThrow(CrdtSchemaError);
    });

    it("rejects loroMap AST that is not a record or object shape", () => {
        expect(() =>
            schema.fromJSON({
                kind: "loro.doc",
                shape: {
                    meta: { kind: "loroMap", value: { kind: "string" } },
                },
            }),
        ).toThrow(CrdtSchemaError);
        expect(() =>
            schema.fromJSON({
                kind: "loro.doc",
                shape: {
                    chats: { kind: "loroMap", value: { kind: "loroText" } },
                },
            }),
        ).toThrow(CrdtSchemaError);
    });

    it("rejects loroMap schemas that are not a record or object shape", () => {
        expect(() => loroMap(json.string() as never)).toThrow(CrdtSchemaError);
        expect(() => loroMap(loroText() as never)).toThrow(CrdtSchemaError);
    });

    it("rebuilds storage from schema kinds after applying encoded state", () => {
        const factory = schema({
            messages: loroList(json.string()),
        });
        const initialized = factory.getInitialized({ messages: ["hi"] });
        const empty = factory.getEmpty();

        empty.applyEncodedState({ update: initialized.getEncodedState() });
        empty.rebuildStorage();

        expect(empty.get("messages")).toBeInstanceOf(LoroList);
        expect(empty.get("messages").toArray()).toEqual(["hi"]);
    });
});
