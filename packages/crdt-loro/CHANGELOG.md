# @pluv/crdt-loro

## 6.0.0

### Major Changes

- 0ee9d2d: Replace `yjs.doc((t) => …)` / `loro.doc((t) => …)` with treaty storage schemas and JSON seeds.

    Declare storage on the shared treaty with `y.schema({ … })` / `l.schema({ … })` from `@pluv/crdt-yjs/schema` and `@pluv/crdt-loro/schema`. JSON leaves use `json` from `@pluv/crdt/schema`. Live Yjs shared types come from `@pluv/crdt-yjs` (`yjs.yText`, `yjs.yArray`, …). Loro container sugar uses matching names on `@pluv/crdt-loro` (`loro.loroText`, `loro.loroList`, `loro.loroMap`, …). `loro.object` is removed; use `loro.loroMap({ … })` or `new LoroMap()`. Serialized combinator nodes use `$`-prefixed kinds (for example `"$union"`). Room-level `initialStorage` is JSON only. `useRawField` and `getRawField` return native Yjs/Loro types instead of `YjsType` / `LoroType` wrappers. `CrdtType` and `InferCrdtJson` are removed.

- 5b783f1: Rewrite `l.loroMap` so dictionary maps take `json.record(...)` and known-key maps take a plain object.

    `l.loroMap(value)` is no longer accepted. Use `l.loroMap(json.record(json.string()))` or `l.loroMap(json.record(l.loroText()))` for dictionaries, and `l.loroMap({ message: json.string(), name: json.string() })` for known keys. `json.record` accepts CRDT nodes so those dictionary maps can nest containers. Closed maps reject missing or extra keys when hydrating JSON seeds.

- 861da09: Define user, presence, and storage once as a **treaty**, then import the same value on the server and the client.

    You no longer split schemas across `authorize.user`, `createIO({ crdt })`, and `createClient({ presence, storage })`. Optional presence/storage procedures live on the treaty and are invoked as `room.treaty.presence.select` / `room.treaty.storage.addMessage`.

    ```ts
    // shared/treaty.ts
    import { createTreaty } from "@pluv/treaty";
    import { json } from "@pluv/crdt/schema";
    import { y } from "@pluv/crdt-yjs/schema";
    import { z } from "zod";

    export const treaty = createTreaty({
        user: z.object({
            id: z.string(),
            name: z.string(),
        }),
        presence: z.object({
            selectionId: z.string().nullable(),
        }),
        storage: y.schema({
            messages: y.yArray(json.string()),
        }),
    });
    ```

    ```ts
    // Before
    const io = createIO()
        .platform(platformNode())
        .config({
            authorize: { secret, user: schema },
            context: () => ({ db }),
        });

    const client = createClient<typeof ioServer>().config({
        authEndpoint: () => "",
        presence: z.object({ selectionId: z.string().nullable() }),
        storage: yjs.storage({
            schema: y.schema({ messages: y.yArray(json.string()) }),
        }),
        initialStorage: { messages: [] },
    });

    // After
    const io = createIO()
        .platform(platformNode())
        .config({
            treaty,
            secret,
            context: () => ({ db }),
        });

    const client = createClient<typeof ioServer>().config({
        authEndpoint: () => "",
        treaty,
        initialStorage: { messages: [] },
    });
    ```

    `y.schema` / `l.schema` are the storage factories (`yjs.storage` / `loro.storage` are removed). Pass `secret` on `.config()`.

    Use `createClient<typeof ioServer>()` when you need server event types. `createClient().config({ treaty, ... })` still works without a server type; pass the runtime treaty so presence and storage infer correctly.

    Treaty user, presence, and client metadata must use Zod 4.2+ or ArkType (Standard Schema and Standard JSON Schema on the same object). See the standard-schema validators changeset for the full validator list.

### Minor Changes

- 048d337: Live storage updates send only the new operations, not the whole document.

    Other clients in the room receive the change itself. Saved storage is still the full snapshot. A client that is missing changes catches up from the server, including when it connects or reconnects.

    An update that depends on changes the server does not have yet is not forwarded to the room. The server asks the sender for that missing history.

### Patch Changes

- 5b783f1: Type `toJSON()` on schema Loro lists, maps, movable lists, texts, and trees from the schema, instead of `any`.

    `getRawField()`, `useRawField()`, and storage procedure resolvers still return native Loro containers. The inferred types are `LoroSchemaList`, `LoroSchemaMap`, `LoroSchemaMovableList`, `LoroSchemaText`, and `LoroSchemaTree`, so a field such as `groceries.toJSON()` is `string[]` rather than `any`.

- Updated dependencies [4058575]
- Updated dependencies [048d337]
- Updated dependencies [ba6805a]
- Updated dependencies [0ee9d2d]
- Updated dependencies [16bfe64]
- Updated dependencies [d10f401]
- Updated dependencies [4058575]
- Updated dependencies [ba18fd7]
- Updated dependencies [4058575]
- Updated dependencies [67ab7f2]
- Updated dependencies [5b783f1]
- Updated dependencies [b7a9042]
- Updated dependencies [80a5c16]
- Updated dependencies [d763a8a]
- Updated dependencies [8fa4d45]
- Updated dependencies [392a989]
- Updated dependencies [1f6f749]
- Updated dependencies [8cde8bd]
- Updated dependencies [ad09444]
- Updated dependencies [861da09]
    - @pluv/types@6.0.0
    - @pluv/crdt@6.0.0

## 5.2.3

### Patch Changes

- 894370a: Loaded room storage is no longer overwritten when another client joins with `initialStorage`.

    - Persistence and `getInitialStorage` take priority over a client's `initialStorage`. Joining an already-seeded room leaves that storage unchanged.
    - The client's `$initialized` storage echo is ignored, so a local snapshot cannot replace server state after load.
    - Two clients connecting at once only load `getInitialStorage` once. If they both try to seed an empty room, only the first `initialStorage` is applied.
    - Yjs and Loro `toJson()` now return the document's actual contents, including when storage was loaded from an encoded snapshot instead of a schema.

- @pluv/crdt@5.2.3
    - @pluv/types@5.2.3

## 5.2.2

### Patch Changes

- @pluv/crdt@5.2.2
    - @pluv/types@5.2.2

## 5.2.1

### Patch Changes

- @pluv/crdt@5.2.1
    - @pluv/types@5.2.1

## 5.2.0

### Minor Changes

- 6b5ee6b: Prevent room teardown from persisting an empty document over saved storage.

    - `IORoom` teardown is now atomic. A second teardown joins the one already in flight instead of re-running it and emitting `onStorageDestroyed` with a document that was already cleared.
    - `IORoom.register` now waits for an in-flight teardown, so a connection arriving mid-teardown re-initializes from storage instead of binding to the cleared document.
    - Added `isDirty()` to `CrdtDocLike`, implemented for the yjs, loro and noop documents. It reports whether a document has ever been written to, and teardown uses it to skip `onStorageDestroyed` for a document that never was. It is not the inverse of `isEmpty()`: deleting all content leaves a document dirty, so emptied storage still persists.
    - Breaking for external `CrdtDocLike` implementations: `isDirty()` is a new required member.

### Patch Changes

- Updated dependencies [6b5ee6b]
    - @pluv/crdt@5.2.0
    - @pluv/types@5.2.0

## 5.1.2

### Patch Changes

- @pluv/crdt@5.1.2
    - @pluv/types@5.1.2

## 5.1.1

### Patch Changes

- @pluv/crdt@5.1.1
    - @pluv/types@5.1.1

## 5.1.0

### Patch Changes

- @pluv/crdt@5.1.0
    - @pluv/types@5.1.0

## 5.0.4

### Patch Changes

- @pluv/crdt@5.0.4
    - @pluv/types@5.0.4

## 5.0.3

### Patch Changes

- @pluv/crdt@5.0.3
    - @pluv/types@5.0.3

## 5.0.2

### Patch Changes

- @pluv/crdt@5.0.2
    - @pluv/types@5.0.2

## 5.0.1

### Patch Changes

- @pluv/crdt@5.0.1
    - @pluv/types@5.0.1

## 5.0.0

### Patch Changes

- @pluv/crdt@5.0.0
- @pluv/types@5.0.0

## 4.1.0

### Minor Changes

- 5aaef94: Add runtime-specific conditional exports for browser, workerd, bun, node, and deno. Cloudflare Workers and Bun resolve to `loro-crdt/bundler`; Node and Deno resolve to `loro-crdt/nodejs`; browsers resolve to bare `loro-crdt`.

### Patch Changes

- @pluv/crdt@4.1.0
- @pluv/types@4.1.0

## 4.0.2

### Patch Changes

- ba5b80e: Fix Node resolution to use loro-crdt/nodejs instead of the bundler WASM entry.
- e1913b3: Upgraded internal dependencies
- Updated dependencies [e1913b3]
    - @pluv/types@4.0.2
    - @pluv/crdt@4.0.2

## 4.0.1

### Patch Changes

- @pluv/crdt@4.0.1
- @pluv/types@4.0.1

## 4.0.0

### Major Changes

- df5c39c: Update all packages to be ESM only.

### Minor Changes

- 037074e: Migrated build process from tsup to tsdown.

### Patch Changes

- 2eb5def: Bumped dependencies.
- Updated dependencies [2eb5def]
- Updated dependencies [df5c39c]
- Updated dependencies [037074e]
    - @pluv/types@4.0.0
    - @pluv/crdt@4.0.0

## 3.2.2

### Patch Changes

- Updated dependencies [8665dbe]
    - @pluv/types@3.2.2
    - @pluv/crdt@3.2.2

## 3.2.1

### Patch Changes

- 1e0c886: Updated crdt internal private properties to use native [private elements](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Classes/Private_elements).
    - @pluv/crdt@3.2.1
    - @pluv/types@3.2.1

## 3.2.0

### Patch Changes

- @pluv/crdt@3.2.0
- @pluv/types@3.2.0

## 3.1.7

### Patch Changes

- @pluv/crdt@3.1.7
- @pluv/types@3.1.7

## 3.1.6

### Patch Changes

- @pluv/crdt@3.1.6
- @pluv/types@3.1.6

## 3.1.5

### Patch Changes

- 6d43c08: Fixed CRDT docs being considered as `empty` even when there are properties (i.e. yjs shared types and loro container types) on the document when they have not been modified.
    - @pluv/crdt@3.1.5
    - @pluv/types@3.1.5

## 3.1.4

### Patch Changes

- @pluv/crdt@3.1.4
- @pluv/types@3.1.4

## 3.1.3

### Patch Changes

- @pluv/crdt@3.1.3
- @pluv/types@3.1.3

## 3.1.2

### Patch Changes

- @pluv/crdt@3.1.2
- @pluv/types@3.1.2

## 3.1.1

### Patch Changes

- @pluv/crdt@3.1.1
- @pluv/types@3.1.1

## 3.1.0

### Patch Changes

- @pluv/crdt@3.1.0
- @pluv/types@3.1.0

## 3.0.0

### Major Changes

- bc1ae91: **BREAKING** Removed deprecated ability to set top-level document types via the yjs shared-type and loro container type utilities (e.g. `yjs.array`, `loro.list`). These must now use the builder type provided in the 1st positional parameter of `yjs.doc` and `loro.doc`.

### Patch Changes

- @pluv/crdt@3.0.0
- @pluv/types@3.0.0

## 2.3.1

### Patch Changes

- @pluv/crdt@2.3.1
- @pluv/types@2.3.1

## 2.3.0

### Patch Changes

- @pluv/crdt@2.3.0
- @pluv/types@2.3.0

## 2.2.8

### Patch Changes

- @pluv/crdt@2.2.8
- @pluv/types@2.2.8

## 2.2.7

### Patch Changes

- @pluv/crdt@2.2.7
- @pluv/types@2.2.7

## 2.2.6

### Patch Changes

- @pluv/crdt@2.2.6
- @pluv/types@2.2.6

## 2.2.5

### Patch Changes

- @pluv/crdt@2.2.5
- @pluv/types@2.2.5

## 2.2.4

### Patch Changes

- @pluv/crdt@2.2.4
- @pluv/types@2.2.4

## 2.2.3

### Patch Changes

- @pluv/crdt@2.2.3
- @pluv/types@2.2.3

## 2.2.2

### Patch Changes

- @pluv/crdt@2.2.2
- @pluv/types@2.2.2

## 2.2.1

### Patch Changes

- @pluv/crdt@2.2.1
- @pluv/types@2.2.1

## 2.2.0

### Patch Changes

- @pluv/crdt@2.2.0
- @pluv/types@2.2.0

## 2.1.0

### Patch Changes

- @pluv/crdt@2.1.0
- @pluv/types@2.1.0

## 2.0.2

### Patch Changes

- 945c47d: Updated deprecation warnings to read that features will be removed in v3 instead of v2.

    Due to an [extremely unfortunate bug in changesets](https://github.com/changesets/changesets/issues/1011), minor and patch changes will create major releases. This caused an unintended v2 release that had no breaking changes. To avoid backtracking and deleting deprecated functionalities right away, the deprecation warnings have been updated so that those APIs will be removed in v3 instead of v2.
    - @pluv/crdt@2.0.2
    - @pluv/types@2.0.2

## 2.0.1

### Patch Changes

- @pluv/crdt@2.0.1
- @pluv/types@2.0.1

## 2.0.0

### Minor Changes

- 0b234d1: **Deprecated** Declaring top-level types on your CRDT storage via the `loro` utility (e.g. `loro.list`) is now deprecated, to be removed in the next major release (v2). Continuing to use the `loro` utility to declare top-level types will log a warning to your console while in development mode (i.e. when `process.env.NODE_ENV === "development"`). To declare top-level types, you should now use the builder type exposed in the storage factory function. See the example below:

    ```ts
    import { loro } from "@pluv/crdt-loro";

    // Before
    loro.doc(() => ({
        // Using the `loro` utility (in this case `loro.map`) when declaring
        // top-level types is now deprecated
        topType: loro.map({
            key1: loro.text(""),
            key2: loro.text(""),
        }),
    }));

    // After
    loro.doc((t) => ({
        // Top-level properties must now use the builder (in this case `t`).
        // This effectively calls `loro.getMap("topType")` to instantiate the type on
        // the root document.
        // This simply returns the native Loro container type (e.g. LoroMap), which
        // allows you operate on your loro container types in a more native way.
        topType: t.map("topType", {
            // Declaring nested types should continue to use the `loro` utilities
            // you've used before
            key1: loro.text(""),
            key2: loro.text(""),
        }),
    }));
    ```

    The functions on the builder type calls the native loro container instantiating methods and returns the native types (e.g. `t.map("topType")` is simply just a `LoroDoc.getMap("topType")`) call under the hood. This allows you to declare your type in a more loro-native and predictable way, and enables declaring more complex initial storage states if needed.

### Patch Changes

- Updated dependencies [047a1d8]
    - @pluv/types@2.0.0
    - @pluv/crdt@2.0.0

## 1.0.2

### Patch Changes

- @pluv/crdt@1.0.2
- @pluv/types@1.0.2

## 1.0.1

### Patch Changes

- @pluv/crdt@1.0.1
- @pluv/types@1.0.1

## 1.0.0

### Major Changes

- af94706: pluv.io is now stable and production ready!

    With this v1 release, pluv.io will now follow [semantic versioning](https://semver.org/) with more comprehensive release notes for future changes to the library.

    Checkout the [full documentation here](https://pluv.io/docs/introduction) to get started today!

### Patch Changes

- Updated dependencies [af94706]
    - @pluv/crdt@1.0.0
    - @pluv/types@1.0.0

## 0.44.2

### Patch Changes

- @pluv/crdt@0.44.2
- @pluv/types@0.44.2

## 0.44.1

### Patch Changes

- @pluv/crdt@0.44.1
- @pluv/types@0.44.1

## 0.44.0

### Patch Changes

- @pluv/crdt@0.44.0
- @pluv/types@0.44.0

## 0.43.0

### Patch Changes

- @pluv/crdt@0.43.0
- @pluv/types@0.43.0

## 0.42.0

### Patch Changes

- @pluv/crdt@0.42.0
- @pluv/types@0.42.0

## 0.41.7

### Patch Changes

- @pluv/crdt@0.41.7
- @pluv/types@0.41.7

## 0.41.6

### Patch Changes

- @pluv/crdt@0.41.6
- @pluv/types@0.41.6

## 0.41.5

### Patch Changes

- @pluv/crdt@0.41.5
- @pluv/types@0.41.5

## 0.41.4

### Patch Changes

- @pluv/crdt@0.41.4
- @pluv/types@0.41.4

## 0.41.3

### Patch Changes

- @pluv/crdt@0.41.3
- @pluv/types@0.41.3

## 0.41.2

### Patch Changes

- @pluv/crdt@0.41.2
- @pluv/types@0.41.2

## 0.41.1

### Patch Changes

- @pluv/crdt@0.41.1
- @pluv/types@0.41.1

## 0.41.0

### Patch Changes

- @pluv/crdt@0.41.0
- @pluv/types@0.41.0

## 0.40.2

### Patch Changes

- @pluv/crdt@0.40.2
- @pluv/types@0.40.2

## 0.40.1

### Patch Changes

- @pluv/crdt@0.40.1
- @pluv/types@0.40.1

## 0.40.0

### Patch Changes

- @pluv/crdt@0.40.0
- @pluv/types@0.40.0

## 0.39.1

### Patch Changes

- @pluv/crdt@0.39.1
- @pluv/types@0.39.1

## 0.39.0

### Patch Changes

- @pluv/crdt@0.39.0
- @pluv/types@0.39.0

## 0.38.14

### Patch Changes

- @pluv/crdt@0.38.14
- @pluv/types@0.38.14

## 0.38.13

### Patch Changes

- @pluv/crdt@0.38.13
- @pluv/types@0.38.13

## 0.38.12

### Patch Changes

- @pluv/crdt@0.38.12
- @pluv/types@0.38.12

## 0.38.11

### Patch Changes

- @pluv/crdt@0.38.11
- @pluv/types@0.38.11

## 0.38.10

### Patch Changes

- @pluv/crdt@0.38.10
- @pluv/types@0.38.10

## 0.38.9

### Patch Changes

- @pluv/crdt@0.38.9
- @pluv/types@0.38.9

## 0.38.8

### Patch Changes

- @pluv/crdt@0.38.8
- @pluv/types@0.38.8

## 0.38.7

### Patch Changes

- @pluv/crdt@0.38.7
- @pluv/types@0.38.7

## 0.38.6

### Patch Changes

- @pluv/crdt@0.38.6
- @pluv/types@0.38.6

## 0.38.5

### Patch Changes

- @pluv/crdt@0.38.5
- @pluv/types@0.38.5

## 0.38.4

### Patch Changes

- @pluv/crdt@0.38.4
- @pluv/types@0.38.4

## 0.38.3

### Patch Changes

- @pluv/crdt@0.38.3
- @pluv/types@0.38.3

## 0.38.2

### Patch Changes

- @pluv/crdt@0.38.2
- @pluv/types@0.38.2

## 0.38.1

### Patch Changes

- @pluv/crdt@0.38.1
- @pluv/types@0.38.1

## 0.38.0

### Patch Changes

- Updated dependencies [f4ceca3]
    - @pluv/types@0.38.0
    - @pluv/crdt@0.38.0

## 0.37.7

### Patch Changes

- @pluv/crdt@0.37.7
- @pluv/types@0.37.7

## 0.37.6

### Patch Changes

- @pluv/crdt@0.37.6
- @pluv/types@0.37.6

## 0.37.5

### Patch Changes

- @pluv/crdt@0.37.5
- @pluv/types@0.37.5

## 0.37.4

### Patch Changes

- @pluv/crdt@0.37.4
- @pluv/types@0.37.4

## 0.37.3

### Patch Changes

- @pluv/crdt@0.37.3
- @pluv/types@0.37.3

## 0.37.2

### Patch Changes

- @pluv/crdt@0.37.2
- @pluv/types@0.37.2

## 0.37.1

### Patch Changes

- @pluv/crdt@0.37.1
- @pluv/types@0.37.1

## 0.37.0

### Patch Changes

- @pluv/crdt@0.37.0
- @pluv/types@0.37.0

## 0.36.0

### Patch Changes

- @pluv/crdt@0.36.0
- @pluv/types@0.36.0

## 0.35.4

### Patch Changes

- @pluv/crdt@0.35.4
- @pluv/types@0.35.4

## 0.35.3

### Patch Changes

- 7c8e7ef: Upgraded `loro-crdt` from `1.3.1` to `1.3.2`.
    - @pluv/crdt@0.35.3
    - @pluv/types@0.35.3

## 0.35.2

### Patch Changes

- Updated dependencies [81cb692]
    - @pluv/types@0.35.2
    - @pluv/crdt@0.35.2

## 0.35.1

### Patch Changes

- 9822786: Added missing `Tree` and `MovableList` types.
- 3cd6571: Added support for undo/redo for `@pluv/crdt-loro`.
    - @pluv/crdt@0.35.1
    - @pluv/types@0.35.1

## 0.35.0

### Patch Changes

- @pluv/crdt@0.35.0
- @pluv/types@0.35.0

## 0.34.1

### Patch Changes

- @pluv/crdt@0.34.1
- @pluv/types@0.34.1

## 0.34.0

### Patch Changes

- @pluv/crdt@0.34.0
- @pluv/types@0.34.0

## 0.33.0

### Minor Changes

- d99ac96: Require peer dependency loro-crdt@^1.0.0.

### Patch Changes

- f54d8ce: Update internal, deprecated `loro-crdt` methods.
    - @pluv/crdt@0.33.0
    - @pluv/types@0.33.0

## 0.32.9

### Patch Changes

- cef5911: Bump `loro-crdt` from `0.16.12` to `1.0.8`.
    - @pluv/crdt@0.32.9
    - @pluv/types@0.32.9

## 0.32.8

### Patch Changes

- @pluv/crdt@0.32.8
- @pluv/types@0.32.8

## 0.32.7

### Patch Changes

- @pluv/crdt@0.32.7
- @pluv/types@0.32.7

## 0.32.6

### Patch Changes

- @pluv/crdt@0.32.6
- @pluv/types@0.32.6

## 0.32.5

### Patch Changes

- @pluv/crdt@0.32.5
- @pluv/types@0.32.5

## 0.32.4

### Patch Changes

- @pluv/crdt@0.32.4
- @pluv/types@0.32.4

## 0.32.3

### Patch Changes

- @pluv/crdt@0.32.3
- @pluv/types@0.32.3

## 0.32.2

### Patch Changes

- @pluv/crdt@0.32.2
- @pluv/types@0.32.2

## 0.32.1

### Patch Changes

- @pluv/crdt@0.32.1
- @pluv/types@0.32.1

## 0.32.0

### Patch Changes

- @pluv/crdt@0.32.0
- @pluv/types@0.32.0

## 0.31.0

### Patch Changes

- @pluv/crdt@0.31.0
- @pluv/types@0.31.0

## 0.30.2

### Patch Changes

- @pluv/crdt@0.30.2
- @pluv/types@0.30.2

## 0.30.1

### Patch Changes

- @pluv/crdt@0.30.1
- @pluv/types@0.30.1

## 0.30.0

### Patch Changes

- 7246a9e: Added `CrdtLibraryType` so that `@pluv/crdt-yjs` and `@pluv/crdt-loro` export a new property `kind` containing an identifier for the crdt.
    - @pluv/crdt@0.30.0
    - @pluv/types@0.30.0

## 0.29.0

### Patch Changes

- @pluv/crdt@0.29.0
- @pluv/types@0.29.0

## 0.28.0

### Patch Changes

- @pluv/crdt@0.28.0
- @pluv/types@0.28.0

## 0.27.0

### Patch Changes

- @pluv/crdt@0.27.0
- @pluv/types@0.27.0

## 0.26.0

### Patch Changes

- @pluv/crdt@0.26.0
- @pluv/types@0.26.0

## 0.25.4

### Patch Changes

- @pluv/crdt@0.25.4
- @pluv/types@0.25.4

## 0.25.3

### Patch Changes

- @pluv/crdt@0.25.3
- @pluv/types@0.25.3

## 0.25.2

### Patch Changes

- @pluv/crdt@0.25.2
- @pluv/types@0.25.2

## 0.25.1

### Patch Changes

- @pluv/crdt@0.25.1
- @pluv/types@0.25.1

## 0.25.0

### Patch Changes

- @pluv/crdt@0.25.0
- @pluv/types@0.25.0

## 0.24.1

### Patch Changes

- @pluv/crdt@0.24.1
- @pluv/types@0.24.1

## 0.24.0

### Patch Changes

- @pluv/crdt@0.24.0
- @pluv/types@0.24.0

## 0.23.0

### Patch Changes

- @pluv/crdt@0.23.0
- @pluv/types@0.23.0

## 0.22.0

### Patch Changes

- @pluv/crdt@0.22.0
- @pluv/types@0.22.0

## 0.21.1

### Patch Changes

- @pluv/crdt@0.21.1
- @pluv/types@0.21.1

## 0.21.0

### Patch Changes

- @pluv/crdt@0.21.0
- @pluv/types@0.21.0

## 0.20.0

### Minor Changes

- 9492085: **BREAKING**: `@pluv/crdt-yjs` and `@pluv/crdt-loro` have been updated so that the utilities to create shared-types/containers no-longer return a wrapper around the underlying shared-types and containers, but rather return the shared-types/containers directly.

    This means that for methods such as `getStorage` from `@pluv/client` and `useStorage` from `@pluv/react`, the shared-types/containers are also returned instead of the wrapper types.

    The motivation for these changes are so that pluv.io is supplementary to `yjs` and `loro-crdt`, instead of having these libraries be an internal implementation of pluv.io.

    ```ts
    // Before

    import { yjs } from "@pluv/crdt-yjs";

    yjs.array([]); // Returns CrdtYjsArray
    yjs.object([]); // Returns CrdtYjsObject

    const room: PluvRoom = /* ... */;

    room.getStorage("messages"); // Returns AbstractCrdtType

    const [, sharedType] = useStorage("messages"); // sharedType is an AbstractCrdtType
    ```

    ```ts
    // Now

    import { yjs } from "@pluv/crdt-yjs";

    yjs.array([]); // Returns yjs.Array
    yjs.object([]); // Returns yjs.Map

    const room: PluvRoom = /* ... */;

    room.getStorage("messages"); // Returns yjs.AbstractType

    const [, sharedType] = useStorage("messages"); // sharedType is a yjs.AbstractType
    ```

    For `@pluv/crdt-loro` specifically, `@pluv/client` relies on [loro events and subscriptions](https://www.loro.dev/docs/tutorial/get_started#event) to detect changes. The `AbstractLoroCrdt` types previously called `Loro.commit` after each change as an abstraction, but now this no-longer happens. To ensure that changes to loro containers are properly handled in `@pluv/react`, make sure to commit your changes whenever possible:

    ```ts
    // Before

    const [data, container] = useStorage("messages");

    // This automatically called Loro.commit under the hood and rerendered the page with updated data.
    container.push(loro.object({ name: "John Doe", age: 35 }));
    ```

    ```ts
    // Now

    const [data, container] = useStorage("messages");

    const doc = useDoc();
    const transact = useTransact();

    // Updates need to be committed back to the doc whenever the changes need to be emitted to other users
    // The returned data also will not update until the changes are commited

    // The two operations below are functionally equivalent
    transact(() => {
        container.push(loro.object({ name: "John Doe", age: 35 }));
    });

    container.push(loro.object({ name: "John Doe", age: 35 }));
    doc.value.commit();
    ```

### Patch Changes

- Updated dependencies [9492085]
    - @pluv/crdt@0.20.0
    - @pluv/types@0.20.0

## 0.19.0

### Patch Changes

- @pluv/crdt@0.19.0
- @pluv/types@0.19.0

## 0.18.0

### Patch Changes

- Updated dependencies [99b5ca9]
    - @pluv/types@0.18.0
    - @pluv/crdt@0.18.0

## 0.17.3

### Patch Changes

- @pluv/crdt@0.17.3
- @pluv/types@0.17.3

## 0.17.2

### Patch Changes

- @pluv/crdt@0.17.2
- @pluv/types@0.17.2

## 0.17.1

### Patch Changes

- @pluv/crdt@0.17.1
- @pluv/types@0.17.1

## 0.17.0

### Patch Changes

- Updated dependencies [507bc00]
    - @pluv/types@0.17.0
    - @pluv/crdt@0.17.0

## 0.16.3

### Patch Changes

- @pluv/crdt@0.16.3
- @pluv/types@0.16.3

## 0.16.2

### Patch Changes

- @pluv/crdt@0.16.2
- @pluv/types@0.16.2

## 0.16.1

### Patch Changes

- @pluv/crdt@0.16.1
- @pluv/types@0.16.1

## 0.16.0

### Patch Changes

- @pluv/crdt@0.16.0
- @pluv/types@0.16.0
