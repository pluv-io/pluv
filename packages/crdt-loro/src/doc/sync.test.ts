import { afterEach, describe, expect, it } from "vitest";
import { json } from "@pluv/crdt/schema";
import { loroMap, loroText, schema } from "../schema";

const docs: { destroy(): void }[] = [];
const factory = schema({ content: loroText() });

const create = () => {
    const doc = factory.getInitialized();

    docs.push(doc);

    return doc;
};

const empty = () => {
    const doc = factory.getEmpty().rebuildStorage();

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

    it("restores inserted text from captureDown", () => {
        const doc = empty();

        doc.transact(() => {
            doc.get("content").insert(0, "hello");
        });

        const snapshot = doc.getEncodedState();
        const update = required(
            doc.captureUpdate(() => {
                doc.get("content").insert(5, " world");
            }),
        );
        const before = empty().applyEncodedState({ update: snapshot });
        const down = before.captureDown(update);
        const live = empty().applyEncodedState({ update: snapshot }).applyEncodedState({ update });

        live.applyEncodedState({ update: down });

        expect(before.toJson()).toEqual({ content: "hello" });
        expect(String((live.toJson() as { content?: string }).content)).toBe("hello");
    });

    it("restores deleted text from captureDown", () => {
        const doc = empty();

        doc.transact(() => {
            doc.get("content").insert(0, "hello");
        });

        const snapshot = doc.getEncodedState();
        const update = required(
            doc.captureUpdate(() => {
                doc.get("content").delete(0, 5);
            }),
        );
        const before = empty().applyEncodedState({ update: snapshot });
        const down = before.captureDown(update);
        const live = empty().applyEncodedState({ update: snapshot }).applyEncodedState({ update });

        live.applyEncodedState({ update: down });

        expect(before.toJson()).toEqual({ content: "hello" });
        expect(String((live.toJson() as { content?: string }).content)).toBe("hello");
    });

    it("keeps later text when an earlier peer down is applied", () => {
        const alice = empty();

        alice.transact(() => {
            alice.get("content").insert(0, "A");
        });

        const start = alice.getEncodedState();
        const bob = empty().applyEncodedState({ update: start });
        const bobUpdate = required(
            bob.captureUpdate(() => {
                bob.get("content").insert(1, "B");
            }),
        );

        alice.applyEncodedState({ update: bobUpdate });

        const aliceUpdate = required(
            alice.captureUpdate(() => {
                alice.get("content").insert(2, "C");
            }),
        );
        const beforeBob = empty().applyEncodedState({ update: start });
        const down = beforeBob.captureDown(bobUpdate);
        const live = empty()
            .applyEncodedState({ update: start })
            .applyEncodedState({ update: bobUpdate })
            .applyEncodedState({ update: aliceUpdate });

        live.applyEncodedState({ update: down });

        expect(String((live.toJson() as { content?: string }).content)).toBe("AC");
    });

    it("gives later inverses new writer clocks", () => {
        const doc = create();

        doc.transact(() => {
            doc.get("content").insert(0, "hello");
        });

        const snapshot = doc.getEncodedState();
        const first = required(
            doc.captureUpdate(() => {
                doc.get("content").insert(5, "!");
            }),
        );
        const downFirst = empty().applyEncodedState({ update: snapshot }).captureDown(first);
        const beforeSecond = doc.getEncodedState();
        const second = required(
            doc.captureUpdate(() => {
                doc.get("content").insert(6, "?");
            }),
        );
        const downSecond = empty().applyEncodedState({ update: beforeSecond }).captureDown(second);
        const firstWriters = new Set(doc.readUpdateVersion(downFirst).map(([id]) => id));
        const secondWriters = new Set(doc.readUpdateVersion(downSecond).map(([id]) => id));

        expect([...firstWriters].some((id) => secondWriters.has(id))).toBe(false);
    });

    it("leaves the before-state document unchanged", () => {
        const doc = create();

        doc.transact(() => {
            doc.get("content").insert(0, "hello");
        });

        const snapshot = doc.getEncodedState();
        const update = required(
            doc.captureUpdate(() => {
                doc.get("content").insert(5, "!");
            }),
        );
        const before = empty().applyEncodedState({ update: snapshot });
        const encoded = before.getEncodedState();

        before.captureDown(update);

        expect(before.getEncodedState()).toBe(encoded);
        expect(before.toJson()).toEqual({ content: "hello" });
    });

    it("restores a deleted map key from captureDown", () => {
        const maps = schema({ meta: loroMap({ title: json.string() }) });
        const doc = maps.getInitialized();

        docs.push(doc);
        doc.transact(() => {
            doc.get("meta").set("title", "hello");
        });

        const snapshot = doc.getEncodedState();
        const update = required(
            doc.captureUpdate(() => {
                doc.get("meta").delete("title");
            }),
        );
        const before = maps.getEmpty().rebuildStorage().applyEncodedState({ update: snapshot });
        const down = before.captureDown(update);
        const live = maps
            .getEmpty()
            .rebuildStorage()
            .applyEncodedState({ update: snapshot })
            .applyEncodedState({ update });

        docs.push(before, live);
        live.applyEncodedState({ update: down });

        expect(live.toJson()).toEqual({ meta: { title: "hello" } });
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
