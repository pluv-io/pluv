import { afterEach, describe, expect, it } from "vitest";
import { loroText, schema } from "../schema";

const docs: { destroy(): void }[] = [];

const create = () => {
    const doc = schema({ content: loroText() }).getInitialized();

    docs.push(doc);

    return doc;
};

const required = (update: string | null): string => {
    if (!update) throw new Error("Expected an update");

    return update;
};

afterEach(() => {
    docs.splice(0).forEach((doc) => doc.destroy());
});

describe("loro storage sync", () => {
    it("returns null from captureUpdate when the function changes nothing", () => {
        expect(create().captureUpdate(() => undefined)).toBeNull();
    });

    it("writes a smaller shallow encoded state that still reloads the document", () => {
        const fullSchema = schema({ content: loroText() });
        const shallowSchema = fullSchema.shallowEncodedState();
        const source = fullSchema.getInitialized();

        docs.push(source);

        source.transact(() => {
            for (let index = 0; index < 300; index += 1) {
                source.get("content").insert(index, "x");
            }
        });

        const full = source.getEncodedState();
        const shallowDoc = shallowSchema.getEmpty().applyEncodedState({ update: full });

        docs.push(shallowDoc);

        const shallow = shallowDoc.getEncodedState();

        expect(Buffer.from(shallow, "base64").byteLength).toBeLessThan(
            Buffer.from(full, "base64").byteLength,
        );

        const reload = shallowSchema.getEmpty().applyEncodedState({ update: shallow });

        docs.push(reload);

        expect(reload.toJson()).toEqual({ content: "x".repeat(300) });
    });

    it("lets an empty copy catch up after a shallow reload", () => {
        const shallowSchema = schema({ content: loroText() }).shallowEncodedState();
        const source = schema({ content: loroText() }).getInitialized();

        docs.push(source);

        source.transact(() => {
            source.get("content").insert(0, "saved text");
        });

        const shallow = shallowSchema
            .getEmpty()
            .applyEncodedState({ update: source.getEncodedState() })
            .getEncodedState();
        const room = shallowSchema.getEmpty().applyEncodedState({ update: shallow });
        const joiner = shallowSchema.getEmpty();

        docs.push(room, joiner);

        joiner.applyEncodedState({ update: room.encodeDiff(joiner.getStateVector()) });

        expect(joiner.toJson()).toEqual({ content: "saved text" });
        expect(joiner.hasPending()).toBe(false);
        expect(
            shallowSchema
                .getEmpty()
                .applyEncodedState({ update: room.encodeDiff("") })
                .toJson(),
        ).toEqual({ content: "saved text" });
    });

    it("replaces an older local copy that cannot merge a later shallow snapshot", () => {
        const fullSchema = schema({ content: loroText() });
        const shallowSchema = fullSchema.shallowEncodedState();
        const source = fullSchema.getInitialized();

        docs.push(source);

        source.transact(() => {
            source.get("content").insert(0, "hello");
        });

        const earlier = source.getEncodedState();

        source.transact(() => {
            source.get("content").insert(5, " world");
        });

        const shallow = shallowSchema
            .getEmpty()
            .applyEncodedState({ update: source.getEncodedState() })
            .getEncodedState();
        const room = shallowSchema.getEmpty().applyEncodedState({ update: shallow });
        const older = shallowSchema.getEmpty().applyEncodedState({ update: earlier });

        docs.push(room, older);

        older.applyEncodedState({ update: room.encodeDiff(older.getStateVector()) });

        expect(older.toJson()).toEqual({ content: "hello world" });
        expect(older.hasPending()).toBe(false);
    });

    it("drops a local edit that cannot merge into a later shallow snapshot", () => {
        const fullSchema = schema({ content: loroText() });
        const shallowSchema = fullSchema.shallowEncodedState();
        const source = fullSchema.getInitialized();

        docs.push(source);

        source.transact(() => {
            source.get("content").insert(0, "hello");
        });

        const earlier = source.getEncodedState();

        source.transact(() => {
            source.get("content").insert(5, " world");
        });

        const shallow = shallowSchema
            .getEmpty()
            .applyEncodedState({ update: source.getEncodedState() })
            .getEncodedState();
        const room = shallowSchema.getEmpty().applyEncodedState({ update: shallow });
        const older = shallowSchema.getInitialized().applyEncodedState({ update: earlier });

        docs.push(room, older);

        older.transact(() => {
            older.get("content").insert(5, " LOCAL");
        });
        older.applyEncodedState({ update: room.encodeDiff(older.getStateVector()) });

        expect(older.toJson()).toEqual({ content: "hello world" });
        expect(older.hasPending()).toBe(false);
    });

    it("ignores a stale IndexedDB backlog after joining from a shallow snapshot", () => {
        const fullSchema = schema({ content: loroText() });
        const shallowSchema = fullSchema.shallowEncodedState();
        const source = fullSchema.getInitialized();

        docs.push(source);

        source.transact(() => {
            source.get("content").insert(0, "hello");
        });

        const earlier = source.getEncodedState();
        const local = shallowSchema.getInitialized().applyEncodedState({ update: earlier });
        const localUpdate = required(
            local.captureUpdate(() => {
                local.get("content").insert(5, " LOCAL");
            }),
        );

        docs.push(local);

        source.transact(() => {
            source.get("content").insert(5, " world");
        });

        const shallow = shallowSchema
            .getEmpty()
            .applyEncodedState({ update: source.getEncodedState() })
            .getEncodedState();
        const joiner = shallowSchema.getEmpty();

        docs.push(joiner);

        joiner.applyEncodedState({ update: shallow });
        expect(() => {
            joiner.batchApplyEncodedState({ updates: [earlier, localUpdate] });
        }).not.toThrow();

        expect(joiner.toJson()).toEqual({ content: "hello world" });
        expect(joiner.hasPending()).toBe(false);
    });

    it("keeps a later update from a batch that also has a stale IndexedDB change", () => {
        const fullSchema = schema({ content: loroText() });
        const shallowSchema = fullSchema.shallowEncodedState();
        const source = fullSchema.getInitialized();

        docs.push(source);

        source.transact(() => {
            source.get("content").insert(0, "hello");
        });

        const earlier = source.getEncodedState();
        const local = shallowSchema.getInitialized().applyEncodedState({ update: earlier });
        const localUpdate = required(
            local.captureUpdate(() => {
                local.get("content").insert(5, " LOCAL");
            }),
        );

        docs.push(local);

        source.transact(() => {
            source.get("content").insert(5, " world");
        });

        const shallow = shallowSchema
            .getEmpty()
            .applyEncodedState({ update: source.getEncodedState() })
            .getEncodedState();
        const room = shallowSchema
            .getEmpty()
            .applyEncodedState({ update: shallow })
            .rebuildStorage();
        const atSnapshot = room.getStateVector();

        docs.push(room);

        room.transact(() => {
            room.get("content").insert(11, "!");
        });

        const joiner = shallowSchema.getEmpty();

        docs.push(joiner);

        joiner.applyEncodedState({ update: shallow });
        joiner.batchApplyEncodedState({
            updates: [localUpdate, room.encodeDiff(atSnapshot)],
        });

        expect(joiner.toJson()).toEqual({ content: "hello world!" });
        expect(joiner.hasPending()).toBe(false);
    });

    it("notifies subscribers and keeps unsubscribe working across a snapshot replace", () => {
        const fullSchema = schema({ content: loroText() });
        const shallowSchema = fullSchema.shallowEncodedState();
        const source = fullSchema.getInitialized();

        docs.push(source);

        source.transact(() => {
            source.get("content").insert(0, "hello");
        });

        const earlier = source.getEncodedState();

        source.transact(() => {
            source.get("content").insert(5, " world");
        });

        const shallow = shallowSchema
            .getEmpty()
            .applyEncodedState({ update: source.getEncodedState() })
            .getEncodedState();
        const room = shallowSchema.getEmpty().applyEncodedState({ update: shallow });
        const older = shallowSchema.getInitialized().applyEncodedState({ update: earlier });
        const seen: string[] = [];

        docs.push(room, older);

        const unsubscribe = older.subscribe((event) => {
            seen.push(event.update);
        });

        older.applyEncodedState({ update: room.encodeDiff(older.getStateVector()) });

        expect(older.toJson()).toEqual({ content: "hello world" });
        expect(seen.length).toBeGreaterThan(0);

        unsubscribe();
        seen.length = 0;
        older.transact(() => {
            older.get("content").insert(11, "!");
        });

        expect(seen).toEqual([]);
    });

    it("reapplies the rest of a batch after replacing from a shallow snapshot", () => {
        const fullSchema = schema({ content: loroText() });
        const shallowSchema = fullSchema.shallowEncodedState();
        const source = fullSchema.getInitialized();

        docs.push(source);

        source.transact(() => {
            source.get("content").insert(0, "hello");
        });

        const earlier = source.getEncodedState();

        source.transact(() => {
            source.get("content").insert(5, " world");
        });

        const room = shallowSchema
            .getInitialized()
            .applyEncodedState({ update: source.getEncodedState() });
        const older = shallowSchema.getInitialized().applyEncodedState({ update: earlier });
        const atSnapshot = room.getStateVector();

        docs.push(room, older);

        room.transact(() => {
            room.get("content").insert(11, "!");
        });

        older.batchApplyEncodedState({
            updates: [room.getEncodedState(), room.encodeDiff(atSnapshot)],
        });

        expect(older.toJson()).toEqual({ content: "hello world!" });
        expect(older.hasPending()).toBe(false);
    });

    it("returns only the changes made inside captureUpdate", () => {
        const source = create();

        source.transact(() => {
            source.get("content").insert(0, "hello");
        });

        const base = source.getEncodedState();
        const extra = required(
            source.captureUpdate(() => {
                source.get("content").insert(5, "!");
            }),
        );

        expect(extra).not.toBe(source.getEncodedState());

        const behind = create().applyEncodedState({ update: base });

        behind.applyEncodedState({ update: extra });

        expect(behind.toJson()).toEqual({ content: "hello!" });
        expect(behind.hasPending()).toBe(false);
    });

    it("fills another copy from its state vector", () => {
        const source = create();

        source.transact(() => {
            source.get("content").insert(0, "server");
        });

        const base = source.getEncodedState();
        const behind = create().applyEncodedState({ update: base });

        source.transact(() => {
            source.get("content").insert(6, " live");
        });

        const diff = source.encodeDiff(behind.getStateVector());
        const synced = create()
            .applyEncodedState({ update: base })
            .applyEncodedState({ update: diff });

        expect(diff).not.toBe(source.getEncodedState());
        expect(synced.toJson()).toEqual({ content: "server live" });
        expect(synced.hasPending()).toBe(false);
    });

    it("returns every change when the state vector is empty", () => {
        const source = create();

        source.transact(() => {
            source.get("content").insert(0, "server live");
        });

        const synced = create().applyEncodedState({ update: source.encodeDiff("") });

        expect(synced.toJson()).toEqual({ content: "server live" });
    });

    it("adds nothing when the state vector is already current", () => {
        const source = create();

        source.transact(() => {
            source.get("content").insert(0, "server");
        });

        const copy = create().applyEncodedState({ update: source.getEncodedState() });

        copy.applyEncodedState({ update: source.encodeDiff(source.getStateVector()) });

        expect(copy.toJson()).toEqual({ content: "server" });
        expect(copy.hasPending()).toBe(false);
    });

    it("waits when a change arrives before the earlier change it needs", () => {
        const source = create();

        source.transact(() => {
            source.get("content").insert(0, "hello");
        });

        const earlier = source.getEncodedState();
        const later = required(
            source.captureUpdate(() => {
                source.get("content").insert(5, " world");
            }),
        );
        const behind = create();

        behind.applyEncodedState({ update: later });

        expect(behind.hasPending()).toBe(true);

        behind.applyEncodedState({ update: earlier });

        expect(behind.hasPending()).toBe(false);
        expect(behind.toJson()).toEqual({ content: "hello world" });
    });

    it("stays pending when a later import does not include the missing changes", () => {
        const source = create();

        source.transact(() => {
            source.get("content").insert(0, "hello");
        });

        const earlier = source.getEncodedState();
        const later = required(
            source.captureUpdate(() => {
                source.get("content").insert(5, " world");
            }),
        );
        const other = create();

        other.transact(() => {
            other.get("content").insert(0, "other");
        });

        const behind = create();

        behind.applyEncodedState({ update: later });
        behind.applyEncodedState({ update: other.getEncodedState() });

        expect(behind.hasPending()).toBe(true);
        expect(behind.toJson()).not.toEqual({ content: "hello world" });

        behind.applyEncodedState({ update: earlier });

        expect(behind.hasPending()).toBe(false);
        expect(String((behind.toJson() as { content?: string }).content)).toContain("hello world");
    });

    it("contains an update only when the oplog has reached its end clocks", () => {
        const source = create();

        source.transact(() => {
            source.get("content").insert(0, "ab");
        });

        const snapshot = source.getEncodedState();
        const removed = required(
            source.captureUpdate(() => {
                source.get("content").delete(0, 1);
            }),
        );
        const earlier = create().applyEncodedState({ update: snapshot });
        const applied = create()
            .applyEncodedState({ update: snapshot })
            .applyEncodedState({ update: removed });

        expect(source.containsUpdate("")).toBe(true);
        expect(source.containsUpdate(removed)).toBe(true);
        expect(earlier.hasPending()).toBe(false);
        expect(earlier.toJson()).toEqual({ content: "ab" });
        expect(earlier.containsUpdate(removed)).toBe(false);
        expect(applied.containsUpdate(removed)).toBe(true);
        expect(applied.toJson()).toEqual({ content: "b" });
    });

    it("reports an applied update with the origin it was given", () => {
        const source = create();

        source.transact(() => {
            source.get("content").insert(0, "hello");
        });

        const target = create();
        const prior = target.getEncodedState();
        const seen: { origin: string | null; update: string }[] = [];

        target.subscribe((event) => {
            seen.push({ origin: event.origin ?? null, update: event.update });
        });
        target.applyEncodedState({ origin: "$storageUpdated", update: source.getEncodedState() });

        expect(seen.map((event) => event.origin)).toEqual(["$storageUpdated"]);
        expect(target.toJson()).toEqual({ content: "hello" });
        expect(target.hasPending()).toBe(false);

        const replay = create()
            .applyEncodedState({ update: prior })
            .applyEncodedState({ update: seen[0]?.update });

        expect(replay.toJson()).toEqual({ content: "hello" });
    });
});
