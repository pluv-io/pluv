import { afterEach, describe, expect, it } from "vitest";
import { loroText, schema } from "../schema";

const docs: { destroy(): void }[] = [];

const factory = schema({ content: loroText() });

const create = () => {
    const doc = factory.getInitialized();

    docs.push(doc);

    return doc;
};

const blank = () => {
    const doc = factory.getEmpty();

    docs.push(doc);

    return doc;
};

const required = (update: string | null): string => {
    if (!update) throw new Error("Expected an update");

    return update;
};

const text = (doc: { value: { getText(key: string): { toString(): string } } }): string =>
    doc.value.getText("content").toString();

afterEach(() => {
    docs.splice(0).forEach((doc) => doc.destroy());
});

const history = () => {
    const source = create();
    const initial = source.getEncodedState();
    const updates: string[] = [];
    const vectors = [source.getStateVector()];

    for (const chunk of ["a", "b", "c", "d", "e"]) {
        updates.push(
            required(
                source.captureUpdate(() => {
                    source.get("content").insert(text(source).length, chunk);
                }),
            ),
        );
        vectors.push(source.getStateVector());
    }

    const replayTo = (count: number) => {
        const doc = blank().applyEncodedState({ update: initial });

        for (const update of updates.slice(0, count)) doc.applyEncodedState({ update });

        return doc;
    };

    return { source, initial, updates, vectors, replayTo };
};

describe("loro encodeDiffRange", () => {
    it("matches a doc built only through to, and encodeDiff still reaches the head", () => {
        const { source, vectors, replayTo } = history();
        const head = vectors[vectors.length - 1] ?? "";

        for (let from = 0; from < vectors.length; from += 1) {
            for (let to = from; to < vectors.length; to += 1) {
                const fromSv = vectors[from] ?? "";
                const toSv = vectors[to] ?? "";
                const range = source.encodeDiffRange(fromSv, toSv);
                const replay = replayTo(from);

                if (from === to) {
                    expect(range).toBeNull();
                    continue;
                }

                expect(range).not.toBeNull();
                replay.applyEncodedState({ update: required(range) });

                const expected = replayTo(to);

                expect(text(replay)).toBe(text(expected));
                expect(replay.getStateVector()).toBe(expected.getStateVector());

                if (to < vectors.length - 1) {
                    expect(replay.getStateVector()).not.toBe(head);
                }

                const overshoot = replayTo(from);

                overshoot.applyEncodedState({ update: source.encodeDiff(fromSv) });

                expect(text(overshoot)).toBe("abcde");
            }
        }
    });

    it("fills from an empty state vector through to and not past it", () => {
        const { source, vectors, replayTo } = history();
        const range = source.encodeDiffRange("", vectors[2] ?? "");
        const replay = blank();

        replay.applyEncodedState({ update: required(range) });

        expect(text(replay)).toBe(text(replayTo(2)));
        expect(text(replay)).not.toBe("abcde");
    });

    it("matches encodeDiff when to is the live head", () => {
        const { source, vectors } = history();
        const from = vectors[1] ?? "";
        const head = vectors[vectors.length - 1] ?? "";
        const range = required(source.encodeDiffRange(from, head));
        const byRange = blank().applyEncodedState({ update: source.encodeDiff("") });

        byRange.applyEncodedState({ update: range });

        const byDiff = blank().applyEncodedState({ update: source.encodeDiff("") });

        byDiff.applyEncodedState({ update: source.encodeDiff(from) });

        expect(text(byRange)).toBe("abcde");
        expect(text(byDiff)).toBe("abcde");
    });

    it("returns null when to is behind from", () => {
        const { source, vectors } = history();

        expect(source.encodeDiffRange(vectors[3] ?? "", vectors[1] ?? "")).toBeNull();
    });

    it("does not change a doc that already applied the range", () => {
        const { source, vectors, replayTo } = history();
        const range = required(source.encodeDiffRange(vectors[1] ?? "", vectors[3] ?? ""));
        const replay = replayTo(1);

        replay.applyEncodedState({ update: range });
        const once = replay.getStateVector();

        replay.applyEncodedState({ update: range });

        expect(replay.getStateVector()).toBe(once);
        expect(text(replay)).toBe(text(replayTo(3)));
    });

    it("reads the start and end clocks of an update", () => {
        const { source, updates, vectors, replayTo } = history();

        updates.forEach((update, index) => {
            const span = source.readUpdateSpan(update);
            const before = replayTo(index);

            expect(span.start.length).toBeGreaterThan(0);
            expect(span.end).toEqual(source.readUpdateVersion(update));

            for (const [client, clock] of span.start) {
                expect(before.readStateVersion(before.getStateVector())).toContainEqual([
                    client,
                    clock,
                ]);
            }

            const replay = replayTo(0);
            const filler = source.encodeDiffRange(vectors[0] ?? "", vectors[index] ?? "");

            if (filler) replay.applyEncodedState({ update: filler });

            replay.applyEncodedState({ update });

            expect(text(replay)).toBe(text(replayTo(index + 1)));
            expect(replay.getStateVector()).toBe(replayTo(index + 1).getStateVector());
        });
    });

    it("keeps a delete inside the window and leaves a later insert out", () => {
        const source = create();

        source.captureUpdate(() => {
            source.get("content").insert(0, "ab");
        });
        const afterAb = source.getStateVector();
        const stateAb = source.getEncodedState();

        source.captureUpdate(() => {
            source.get("content").delete(0, 1);
        });
        source.captureUpdate(() => {
            source.get("content").insert(1, "c");
        });
        const afterC = source.getStateVector();

        source.captureUpdate(() => {
            source.get("content").insert(2, "d");
        });
        source.captureUpdate(() => {
            source.get("content").delete(2, 1);
        });

        const range = required(source.encodeDiffRange(afterAb, afterC));
        const replay = blank().applyEncodedState({ update: stateAb });

        expect(text(replay)).toBe("ab");

        replay.applyEncodedState({ update: range });

        expect(text(replay)).toBe("bc");
        expect(replay.getStateVector()).toBe(afterC);
        expect(replay.getStateVector()).not.toBe(source.getStateVector());
    });

    it("cuts one insert at a state vector in the middle of that text", () => {
        const source = create();

        source.captureUpdate(() => {
            source.get("content").insert(0, "abc");
        });
        const mid = source.getStateVector();

        source.captureUpdate(() => {
            source.get("content").insert(3, "def");
        });

        const prefix = blank();

        prefix.applyEncodedState({ update: required(source.encodeDiffRange("", mid)) });

        expect(text(prefix)).toBe("abc");

        const rest = blank().applyEncodedState({ update: prefix.getEncodedState() });

        rest.applyEncodedState({
            update: required(source.encodeDiffRange(mid, source.getStateVector())),
        });

        expect(text(rest)).toBe("abcdef");
    });

    it("omits the other peer's later edit", () => {
        const first = create();
        const second = create();

        first.value.setPeerId("1");
        second.value.setPeerId("2");

        first.captureUpdate(() => {
            first.get("content").insert(0, "A1");
        });
        const afterA1 = first.getStateVector();
        const stateA1 = first.getEncodedState();

        second.applyEncodedState({ update: first.encodeDiff(second.getStateVector()) });
        second.captureUpdate(() => {
            second.get("content").insert(text(second).length, "B");
        });
        first.applyEncodedState({ update: second.encodeDiff(first.getStateVector()) });
        const afterB = first.getStateVector();

        first.captureUpdate(() => {
            first.get("content").insert(text(first).length, "A2");
        });

        const untilB = blank().applyEncodedState({ update: stateA1 });

        untilB.applyEncodedState({
            update: required(first.encodeDiffRange(afterA1, afterB)),
        });

        expect(text(untilB)).toBe("A1B");
        expect(untilB.getStateVector()).toBe(afterB);
        expect(untilB.getStateVector()).not.toBe(first.getStateVector());

        const beforeB = blank();

        beforeB.applyEncodedState({
            update: required(first.encodeDiffRange("", afterA1)),
        });

        expect(text(beforeB)).toBe("A1");
    });
});
