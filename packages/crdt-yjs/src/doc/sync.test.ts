import { afterEach, describe, expect, it } from "vitest";
import { json } from "@pluv/crdt/schema";
import { schema, yMap, yText } from "../schema";

const docs: { destroy(): void }[] = [];
const factory = schema({ content: yText() });

const create = () => {
    const doc = factory.getInitialized();

    docs.push(doc);

    return doc;
};

const empty = () => {
    const doc = factory.getEmpty({ gc: false }).rebuildStorage();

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

describe("yjs storage sync", () => {
    it("returns null from captureUpdate when the function changes nothing", () => {
        expect(create().captureUpdate(() => undefined)).toBeNull();
    });

    it("returns only the changes made inside captureUpdate", () => {
        const source = create();

        source.get("content").insert(0, "hello");

        const base = source.getEncodedState();
        const extra = required(source.captureUpdate(() => source.get("content").insert(5, "!")));

        expect(extra).not.toBe(source.getEncodedState());

        const behind = create().applyEncodedState({ update: base });

        behind.applyEncodedState({ update: extra });

        expect(behind.toJson()).toEqual({ content: "hello!" });
        expect(behind.hasPending()).toBe(false);
    });

    it("fills another copy from its state vector", () => {
        const source = create();

        source.get("content").insert(0, "server");

        const base = source.getEncodedState();
        const behind = create().applyEncodedState({ update: base });

        source.get("content").insert(6, " live");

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

        source.get("content").insert(0, "server live");

        const synced = create().applyEncodedState({ update: source.encodeDiff("") });

        expect(synced.toJson()).toEqual({ content: "server live" });
    });

    it("adds nothing when the state vector is already current", () => {
        const source = create();

        source.get("content").insert(0, "server");

        const copy = create().applyEncodedState({ update: source.getEncodedState() });

        copy.applyEncodedState({ update: source.encodeDiff(source.getStateVector()) });

        expect(copy.toJson()).toEqual({ content: "server" });
        expect(copy.hasPending()).toBe(false);
    });

    it("waits when a change arrives before the earlier change it needs", () => {
        const source = create();

        source.get("content").insert(0, "hello");

        const earlier = source.getEncodedState();
        const later = required(
            source.captureUpdate(() => source.get("content").insert(5, " world")),
        );
        const behind = create();

        behind.applyEncodedState({ update: later });

        expect(behind.hasPending()).toBe(true);

        behind.applyEncodedState({ update: earlier });

        expect(behind.hasPending()).toBe(false);
        expect(behind.toJson()).toEqual({ content: "hello world" });
    });

    it("reports an applied update with the origin it was given", () => {
        const source = create();

        source.get("content").insert(0, "hello");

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

    it("restores inserted text from captureDown", () => {
        const doc = create();

        doc.get("content").insert(0, "hello");

        const snapshot = doc.getEncodedState();
        const update = required(doc.captureUpdate(() => doc.get("content").insert(5, " world")));
        const before = create().applyEncodedState({ update: snapshot });
        const down = before.captureDown(update);
        const live = create().applyEncodedState({ update: snapshot }).applyEncodedState({ update });

        live.applyEncodedState({ update: down });

        expect(before.toJson()).toEqual({ content: "hello" });
        expect(live.toJson()).toEqual({ content: "hello" });
    });

    it("restores deleted text from captureDown", () => {
        const doc = create();

        doc.get("content").insert(0, "hello");

        const snapshot = doc.getEncodedState();
        const update = required(doc.captureUpdate(() => doc.get("content").delete(0, 5)));
        const before = create().applyEncodedState({ update: snapshot });
        const down = before.captureDown(update);
        const live = create().applyEncodedState({ update: snapshot }).applyEncodedState({ update });

        live.applyEncodedState({ update: down });

        expect(before.toJson()).toEqual({ content: "hello" });
        expect(live.toJson()).toEqual({ content: "hello" });
    });

    it("keeps later text when an earlier peer down is applied", () => {
        const alice = empty();

        alice.get("content").insert(0, "A");

        const start = alice.getEncodedState();
        const bob = empty().applyEncodedState({ update: start });
        const bobUpdate = required(bob.captureUpdate(() => bob.get("content").insert(1, "B")));

        alice.applyEncodedState({ update: bobUpdate });

        const aliceUpdate = required(
            alice.captureUpdate(() => alice.get("content").insert(2, "C")),
        );
        const beforeBob = empty().applyEncodedState({ update: start });
        const down = beforeBob.captureDown(bobUpdate);
        const live = empty()
            .applyEncodedState({ update: start })
            .applyEncodedState({ update: bobUpdate })
            .applyEncodedState({ update: aliceUpdate });

        live.applyEncodedState({ update: down });

        expect(live.toJson()).toEqual({ content: "AC" });
    });

    it("gives later inverses new writer clocks", () => {
        const doc = empty();

        doc.get("content").insert(0, "hello");

        const snapshot = doc.getEncodedState();
        const first = required(doc.captureUpdate(() => doc.get("content").delete(0, 1)));
        const before = empty().applyEncodedState({ update: snapshot });
        const downFirst = before.captureDown(first);

        before.applyEncodedState({ update: first });

        const beforeSecond = doc.getEncodedState();
        const second = required(doc.captureUpdate(() => doc.get("content").delete(0, 1)));
        const downSecond = before.captureDown(second);
        const known = new Set(
            [
                ...doc.readUpdateVersion(snapshot),
                ...doc.readUpdateVersion(first),
                ...doc.readUpdateVersion(second),
            ].map(([id]) => id),
        );
        const firstWriters = doc
            .readUpdateVersion(downFirst)
            .map(([id]) => id)
            .filter((id) => !known.has(id));
        const secondWriters = doc
            .readUpdateVersion(downSecond)
            .map(([id]) => id)
            .filter((id) => !known.has(id));
        const live = empty()
            .applyEncodedState({ update: beforeSecond })
            .applyEncodedState({ update: second });

        live.applyEncodedState({ update: downSecond });
        live.applyEncodedState({ update: downFirst });

        expect(firstWriters.length).toBeGreaterThan(0);
        expect(secondWriters.length).toBeGreaterThan(0);
        expect(firstWriters.some((id) => secondWriters.includes(id))).toBe(false);
        expect(live.toJson()).toEqual({ content: "hello" });
    });

    it("leaves the before-state document unchanged", () => {
        const doc = create();

        doc.get("content").insert(0, "hello");

        const snapshot = doc.getEncodedState();
        const update = required(doc.captureUpdate(() => doc.get("content").insert(5, "!")));
        const before = create().applyEncodedState({ update: snapshot });
        const encoded = before.getEncodedState();

        before.captureDown(update);

        expect(before.getEncodedState()).toBe(encoded);
        expect(before.toJson()).toEqual({ content: "hello" });
    });

    it("restores a deleted map key from captureDown", () => {
        const maps = schema({ meta: yMap(json.string()) });
        const doc = maps.getInitialized();

        docs.push(doc);
        doc.get("meta").set("title", "hello");

        const snapshot = doc.getEncodedState();
        const update = required(doc.captureUpdate(() => doc.get("meta").delete("title")));
        const before = maps.getEmpty({ gc: false }).applyEncodedState({ update: snapshot });
        const down = before.captureDown(update);
        const live = maps.getEmpty().applyEncodedState({ update: snapshot }).applyEncodedState({
            update,
        });

        docs.push(before, live);
        live.applyEncodedState({ update: down });

        expect(live.toJson()).toEqual({ meta: { title: "hello" } });
    });

    it("treats a missing pending field as unknown", () => {
        const doc = create();

        expect(doc.canDetectPending()).toBe(true);

        delete (doc.value.store as { pendingStructs?: unknown }).pendingStructs;

        expect(doc.canDetectPending()).toBe(false);
        expect(doc.hasPending()).toBe(true);
    });
});
