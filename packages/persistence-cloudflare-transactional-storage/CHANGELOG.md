# @pluv/persistence-cloudflare-transactional-storage

## 6.0.0

### Major Changes

- ba6805a: Require Cloudflare WebSocket hibernation and SQLite-backed Durable Object storage.

    `platformCloudflare({ mode: "attached" })` (standard WebSocket API listeners) is no longer supported. Durable Objects must implement `webSocketMessage`, `webSocketClose`, and `webSocketError` and forward them to the room.

    Key-value Durable Object storage is no longer supported. `PersistenceCloudflareTransactionalStorage({ mode: "kv" })` has been removed; persistence always uses SQLite. Create rooms with `new_sqlite_classes` (or `"storage": "sqlite"`). Existing KV-backed namespaces need a new SQLite Durable Object class and a data move—Cloudflare does not offer an in-place storage-backend switch.

### Minor Changes

- 224f0d6: `onStorageEdits` keeps each edit until the listener returns and a document snapshot that contains it has been saved. The same `seq` and the same bytes are sent again after a throw or a restart. A returned base is not kept. A later wake with no snapshot reads `getInitialStorage` again. A failed history write does not replace the stored snapshot. A later wake applies stored edits the loaded document does not contain, then those drafts, before they are stamped.

    A custom `AbstractPersistence` implements the storage-edit outbox. The Redis and Cloudflare adapters implement it here. No listener writes nothing, and a room that no longer has a listener deletes rows left behind.

### Patch Changes

- Updated dependencies [4058575]
- Updated dependencies [b5d7caf]
- Updated dependencies [048d337]
- Updated dependencies [d55f1f7]
- Updated dependencies [a521c50]
- Updated dependencies [ba6805a]
- Updated dependencies [0ee9d2d]
- Updated dependencies [16bfe64]
- Updated dependencies [d10f401]
- Updated dependencies [4058575]
- Updated dependencies [37316c7]
- Updated dependencies [ba18fd7]
- Updated dependencies [d46b156]
- Updated dependencies [f978762]
- Updated dependencies [4058575]
- Updated dependencies [38bd287]
- Updated dependencies [67ab7f2]
- Updated dependencies [7d858b0]
- Updated dependencies [224f0d6]
- Updated dependencies [b7a9042]
- Updated dependencies [267eb86]
- Updated dependencies [8ca1791]
- Updated dependencies [80a5c16]
- Updated dependencies [b992567]
- Updated dependencies [d763a8a]
- Updated dependencies [8fa4d45]
- Updated dependencies [392a989]
- Updated dependencies [ba4ab54]
- Updated dependencies [5cac309]
- Updated dependencies [1f6f749]
- Updated dependencies [b506710]
- Updated dependencies [8cde8bd]
- Updated dependencies [ad09444]
- Updated dependencies [861da09]
    - @pluv/types@6.0.0
    - @pluv/io@6.0.0

## 5.2.3

### Patch Changes

- Updated dependencies [894370a]
    - @pluv/io@5.2.3
    - @pluv/types@5.2.3

## 5.2.2

### Patch Changes

- 20cc70c: Fix Cloudflare room storage being lost after Durable Object hibernation.

    `$updateStorage` was writing to the default in-memory persistence because `CloudflarePlatform.initialize()` reused that adapter instead of Durable Object SQLite. Hibernation dropped the in-memory map, so a later reload restored the last `onStorageDestroyed` snapshot.

    - `CloudflarePlatform.initialize()` now attaches `PersistenceCloudflareTransactionalStorage` (sqlite) unless a custom persistence adapter was provided.
    - `PersistenceCloudflareTransactionalStorage.initialize()` now copies Durable Object state onto the returned instance, so reads and writes actually hit SQLite instead of no-opping.

- @pluv/io@5.2.2
    - @pluv/types@5.2.2

## 5.2.1

### Patch Changes

- Updated dependencies [9727ac6]
    - @pluv/io@5.2.1
    - @pluv/types@5.2.1

## 5.2.0

### Patch Changes

- Updated dependencies [6b5ee6b]
    - @pluv/types@5.2.0
    - @pluv/io@5.2.0

## 5.1.2

### Patch Changes

- Updated dependencies [4e1c174]
    - @pluv/io@5.1.2
    - @pluv/types@5.1.2

## 5.1.1

### Patch Changes

- 8ebe119: Avoid stale Yjs docs and racing storage writes.

    - `PluvYjsProvider.doc` now reads the room's current doc instead of snapshotting it in the constructor, so the provider stays valid after destroy/re-init.
    - `$updateStorage` awaits `setStorageState` before continuing, so concurrent updates cannot persist an older snapshot.
    - Cloudflare transactional storage no longer sets `allowConcurrency: true` on storage puts.

- Updated dependencies [8ebe119]
    - @pluv/io@5.1.1
    - @pluv/types@5.1.1

## 5.1.0

### Patch Changes

- @pluv/io@5.1.0
    - @pluv/types@5.1.0

## 5.0.4

### Patch Changes

- @pluv/io@5.0.4
    - @pluv/types@5.0.4

## 5.0.3

### Patch Changes

- Updated dependencies [9cf4662]
- Updated dependencies [23f608e]
    - @pluv/io@5.0.3
    - @pluv/types@5.0.3

## 5.0.2

### Patch Changes

- @pluv/io@5.0.2
    - @pluv/types@5.0.2

## 5.0.1

### Patch Changes

- @pluv/io@5.0.1
    - @pluv/types@5.0.1

## 5.0.0

### Patch Changes

- @pluv/io@5.0.0
- @pluv/types@5.0.0

## 4.1.0

### Patch Changes

- @pluv/io@4.1.0
- @pluv/types@4.1.0

## 4.0.2

### Patch Changes

- e1913b3: Upgraded internal dependencies
- Updated dependencies [e1913b3]
    - @pluv/types@4.0.2
    - @pluv/io@4.0.2

## 4.0.1

### Patch Changes

- @pluv/io@4.0.1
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
- Updated dependencies [c142910]
- Updated dependencies [037074e]
- Updated dependencies [07e2a1e]
    - @pluv/types@4.0.0
    - @pluv/io@4.0.0

## 3.2.2

### Patch Changes

- Updated dependencies [8665dbe]
    - @pluv/types@3.2.2
    - @pluv/io@3.2.2

## 3.2.1

### Patch Changes

- @pluv/io@3.2.1
- @pluv/types@3.2.1

## 3.2.0

### Patch Changes

- Updated dependencies [6d2b257]
    - @pluv/io@3.2.0
    - @pluv/types@3.2.0

## 3.1.7

### Patch Changes

- Updated dependencies [f1d56d9]
    - @pluv/io@3.1.7
    - @pluv/types@3.1.7

## 3.1.6

### Patch Changes

- @pluv/io@3.1.6
- @pluv/types@3.1.6

## 3.1.5

### Patch Changes

- @pluv/io@3.1.5
- @pluv/types@3.1.5

## 3.1.4

### Patch Changes

- @pluv/io@3.1.4
- @pluv/types@3.1.4

## 3.1.3

### Patch Changes

- Updated dependencies [651a9f8]
    - @pluv/io@3.1.3
    - @pluv/types@3.1.3

## 3.1.2

### Patch Changes

- Updated dependencies [8f138aa]
    - @pluv/io@3.1.2
    - @pluv/types@3.1.2

## 3.1.1

### Patch Changes

- Updated dependencies [7b719bf]
    - @pluv/io@3.1.1
    - @pluv/types@3.1.1

## 3.1.0

### Patch Changes

- Updated dependencies [a40f4dc]
    - @pluv/io@3.1.0
    - @pluv/types@3.1.0

## 3.0.0

### Patch Changes

- @pluv/io@3.0.0
- @pluv/types@3.0.0

## 2.3.1

### Patch Changes

- @pluv/io@2.3.1
- @pluv/types@2.3.1

## 2.3.0

### Patch Changes

- @pluv/io@2.3.0
- @pluv/types@2.3.0

## 2.2.8

### Patch Changes

- Updated dependencies [b60ccd8]
    - @pluv/io@2.2.8
    - @pluv/types@2.2.8

## 2.2.7

### Patch Changes

- Updated dependencies [ec2717b]
    - @pluv/io@2.2.7
    - @pluv/types@2.2.7

## 2.2.6

### Patch Changes

- @pluv/io@2.2.6
- @pluv/types@2.2.6

## 2.2.5

### Patch Changes

- @pluv/io@2.2.5
- @pluv/types@2.2.5

## 2.2.4

### Patch Changes

- @pluv/io@2.2.4
- @pluv/types@2.2.4

## 2.2.3

### Patch Changes

- @pluv/io@2.2.3
- @pluv/types@2.2.3

## 2.2.2

### Patch Changes

- @pluv/io@2.2.2
- @pluv/types@2.2.2

## 2.2.1

### Patch Changes

- @pluv/io@2.2.1
- @pluv/types@2.2.1

## 2.2.0

### Patch Changes

- Updated dependencies [cb660cd]
    - @pluv/io@2.2.0
    - @pluv/types@2.2.0

## 2.1.0

### Patch Changes

- @pluv/io@2.1.0
- @pluv/types@2.1.0

## 2.0.2

### Patch Changes

- @pluv/io@2.0.2
- @pluv/types@2.0.2

## 2.0.1

### Patch Changes

- @pluv/io@2.0.1
- @pluv/types@2.0.1

## 2.0.0

### Patch Changes

- Updated dependencies [047a1d8]
    - @pluv/types@2.0.0
    - @pluv/io@2.0.0

## 1.0.2

### Patch Changes

- @pluv/io@1.0.2
- @pluv/types@1.0.2

## 1.0.1

### Patch Changes

- Updated dependencies [c583be9]
    - @pluv/io@1.0.1
    - @pluv/types@1.0.1

## 1.0.0

### Major Changes

- af94706: pluv.io is now stable and production ready!

    With this v1 release, pluv.io will now follow [semantic versioning](https://semver.org/) with more comprehensive release notes for future changes to the library.

    Checkout the [full documentation here](https://pluv.io/docs/introduction) to get started today!

### Patch Changes

- Updated dependencies [af94706]
    - @pluv/io@1.0.0
    - @pluv/types@1.0.0

## 0.44.2

### Patch Changes

- @pluv/io@0.44.2
- @pluv/types@0.44.2

## 0.44.1

### Patch Changes

- @pluv/io@0.44.1
- @pluv/types@0.44.1

## 0.44.0

### Patch Changes

- @pluv/io@0.44.0
- @pluv/types@0.44.0

## 0.43.0

### Patch Changes

- Updated dependencies [e60a677]
- Updated dependencies [0063e80]
- Updated dependencies [244a973]
- Updated dependencies [4b0fbb3]
    - @pluv/io@0.43.0
    - @pluv/types@0.43.0

## 0.42.0

### Minor Changes

- 5c2c71d: **BREAKING** Updated the `PersistenceCloudflareTransactionalStorage` constructor so require a new property `mode` (either `kv` or `sqlite`). `sqlite` makes use of `DurableObject` SQLite storage, and `kv` makes use of their key-value storage. `platformCloudflare` now sets the underlying `PersistenceCloudflareTransactionalStorage` to use the `sqlite` mode by default (was previously using `kv`). For more information on the differences, please refer to [Cloudflare's documentation](https://developers.cloudflare.com/durable-objects/api/storage-api/#sql-api).

    To continue using the `kv` mode, you will need to install `@pluv/persistence-cloudflare-transactional-storage` and provide it manually to `platformCloudflare` with your desired mode.

    ```ts
    platformCloudflare({
        // ...
        persistence: new PersistenceCloudflareTransactionalStorage({ mode: "kv" }),
        // ...
    });
    ```

- 4ce32ee: **BREAKING** `Persistence.getUsers` now returns a map of connection id strings to user JSON objects instead of an array of user JSON objects. This change is intended to be internal only and generally non-breaking.

### Patch Changes

- Updated dependencies [cf1529a]
    - @pluv/io@0.42.0
    - @pluv/types@0.42.0

## 0.41.7

### Patch Changes

- @pluv/io@0.41.7
- @pluv/types@0.41.7

## 0.41.6

### Patch Changes

- @pluv/io@0.41.6
- @pluv/types@0.41.6

## 0.41.5

### Patch Changes

- @pluv/io@0.41.5
- @pluv/types@0.41.5

## 0.41.4

### Patch Changes

- @pluv/io@0.41.4
- @pluv/types@0.41.4

## 0.41.3

### Patch Changes

- Updated dependencies [49051c0]
    - @pluv/io@0.41.3
    - @pluv/types@0.41.3

## 0.41.2

### Patch Changes

- @pluv/io@0.41.2
- @pluv/types@0.41.2

## 0.41.1

### Patch Changes

- @pluv/io@0.41.1
- @pluv/types@0.41.1

## 0.41.0

### Patch Changes

- Updated dependencies [73adf21]
- Updated dependencies [f02a430]
- Updated dependencies [0b908b3]
- Updated dependencies [6422f3b]
- Updated dependencies [555b88d]
- Updated dependencies [a663c65]
- Updated dependencies [555b88d]
    - @pluv/io@0.41.0
    - @pluv/types@0.41.0

## 0.40.2

### Patch Changes

- @pluv/io@0.40.2
- @pluv/types@0.40.2

## 0.40.1

### Patch Changes

- @pluv/io@0.40.1
- @pluv/types@0.40.1

## 0.40.0

### Patch Changes

- @pluv/io@0.40.0
- @pluv/types@0.40.0

## 0.39.1

### Patch Changes

- @pluv/io@0.39.1
- @pluv/types@0.39.1

## 0.39.0

### Patch Changes

- Updated dependencies [fe6e239]
- Updated dependencies [737d508]
    - @pluv/io@0.39.0
    - @pluv/types@0.39.0

## 0.38.14

### Patch Changes

- @pluv/io@0.38.14
- @pluv/types@0.38.14

## 0.38.13

### Patch Changes

- Updated dependencies [809afd3]
    - @pluv/io@0.38.13
    - @pluv/types@0.38.13

## 0.38.12

### Patch Changes

- @pluv/io@0.38.12
- @pluv/types@0.38.12

## 0.38.11

### Patch Changes

- @pluv/io@0.38.11
- @pluv/types@0.38.11

## 0.38.10

### Patch Changes

- @pluv/io@0.38.10
- @pluv/types@0.38.10

## 0.38.9

### Patch Changes

- @pluv/io@0.38.9
- @pluv/types@0.38.9

## 0.38.8

### Patch Changes

- @pluv/io@0.38.8
- @pluv/types@0.38.8

## 0.38.7

### Patch Changes

- @pluv/io@0.38.7
- @pluv/types@0.38.7

## 0.38.6

### Patch Changes

- @pluv/io@0.38.6
- @pluv/types@0.38.6

## 0.38.5

### Patch Changes

- @pluv/io@0.38.5
- @pluv/types@0.38.5

## 0.38.4

### Patch Changes

- @pluv/io@0.38.4
- @pluv/types@0.38.4

## 0.38.3

### Patch Changes

- Updated dependencies [8346273]
    - @pluv/io@0.38.3
    - @pluv/types@0.38.3

## 0.38.2

### Patch Changes

- Updated dependencies [039cd64]
    - @pluv/io@0.38.2
    - @pluv/types@0.38.2

## 0.38.1

### Patch Changes

- @pluv/io@0.38.1
- @pluv/types@0.38.1

## 0.38.0

### Patch Changes

- Updated dependencies [f4ceca3]
    - @pluv/types@0.38.0
    - @pluv/io@0.38.0

## 0.37.7

### Patch Changes

- @pluv/io@0.37.7
- @pluv/types@0.37.7

## 0.37.6

### Patch Changes

- Updated dependencies [3a874f1]
    - @pluv/io@0.37.6
    - @pluv/types@0.37.6

## 0.37.5

### Patch Changes

- Updated dependencies [9a9ecee]
    - @pluv/io@0.37.5
    - @pluv/types@0.37.5

## 0.37.4

### Patch Changes

- @pluv/io@0.37.4
- @pluv/types@0.37.4

## 0.37.3

### Patch Changes

- @pluv/io@0.37.3
- @pluv/types@0.37.3

## 0.37.2

### Patch Changes

- @pluv/io@0.37.2
- @pluv/types@0.37.2

## 0.37.1

### Patch Changes

- @pluv/io@0.37.1
- @pluv/types@0.37.1

## 0.37.0

### Patch Changes

- Updated dependencies [9b74abb]
    - @pluv/io@0.37.0
    - @pluv/types@0.37.0

## 0.36.0

### Patch Changes

- @pluv/io@0.36.0
- @pluv/types@0.36.0

## 0.35.4

### Patch Changes

- Updated dependencies [5d3a56f]
    - @pluv/io@0.35.4
    - @pluv/types@0.35.4

## 0.35.3

### Patch Changes

- @pluv/io@0.35.3
- @pluv/types@0.35.3

## 0.35.2

### Patch Changes

- Updated dependencies [81cb692]
    - @pluv/types@0.35.2
    - @pluv/io@0.35.2

## 0.35.1

### Patch Changes

- @pluv/io@0.35.1
- @pluv/types@0.35.1

## 0.35.0

### Patch Changes

- Updated dependencies [c9073ad]
    - @pluv/io@0.35.0
    - @pluv/types@0.35.0

## 0.34.1

### Patch Changes

- Updated dependencies [d639427]
    - @pluv/io@0.34.1
    - @pluv/types@0.34.1

## 0.34.0

### Patch Changes

- Updated dependencies [0c920ea]
- Updated dependencies [70af3b2]
    - @pluv/io@0.34.0
    - @pluv/types@0.34.0

## 0.33.0

### Patch Changes

- @pluv/io@0.33.0
- @pluv/types@0.33.0

## 0.32.9

### Patch Changes

- @pluv/io@0.32.9
- @pluv/types@0.32.9

## 0.32.8

### Patch Changes

- Updated dependencies [e659f8a]
    - @pluv/io@0.32.8
    - @pluv/types@0.32.8

## 0.32.7

### Patch Changes

- @pluv/io@0.32.7
- @pluv/types@0.32.7

## 0.32.6

### Patch Changes

- Updated dependencies [c0956e7]
    - @pluv/io@0.32.6
    - @pluv/types@0.32.6

## 0.32.5

### Patch Changes

- @pluv/io@0.32.5
- @pluv/types@0.32.5

## 0.32.4

### Patch Changes

- @pluv/io@0.32.4
- @pluv/types@0.32.4

## 0.32.3

### Patch Changes

- Updated dependencies [bb21274]
    - @pluv/io@0.32.3
    - @pluv/types@0.32.3

## 0.32.2

### Patch Changes

- Updated dependencies [890d45b]
    - @pluv/io@0.32.2
    - @pluv/types@0.32.2

## 0.32.1

### Patch Changes

- @pluv/io@0.32.1
- @pluv/types@0.32.1

## 0.32.0

### Patch Changes

- Updated dependencies [cde5305]
    - @pluv/io@0.32.0
    - @pluv/types@0.32.0

## 0.31.0

### Patch Changes

- Updated dependencies [b3c31d7]
    - @pluv/io@0.31.0
    - @pluv/types@0.31.0

## 0.30.2

### Patch Changes

- @pluv/io@0.30.2
- @pluv/types@0.30.2

## 0.30.1

### Patch Changes

- Updated dependencies [b9c3633]
    - @pluv/io@0.30.1
    - @pluv/types@0.30.1

## 0.30.0

### Patch Changes

- Updated dependencies [7246a9e]
    - @pluv/io@0.30.0
    - @pluv/types@0.30.0

## 0.29.0

### Patch Changes

- @pluv/io@0.29.0
- @pluv/types@0.29.0

## 0.28.0

### Patch Changes

- @pluv/io@0.28.0
- @pluv/types@0.28.0

## 0.27.0

### Patch Changes

- Updated dependencies [19ed36c]
- Updated dependencies [e309b0b]
    - @pluv/io@0.27.0
    - @pluv/types@0.27.0

## 0.26.0

### Patch Changes

- @pluv/io@0.26.0
- @pluv/types@0.26.0

## 0.25.4

### Patch Changes

- Updated dependencies [7a9080c]
    - @pluv/io@0.25.4
    - @pluv/types@0.25.4

## 0.25.3

### Patch Changes

- Updated dependencies [50d9b96]
    - @pluv/io@0.25.3
    - @pluv/types@0.25.3

## 0.25.2

### Patch Changes

- Updated dependencies [60a0bf1]
    - @pluv/io@0.25.2
    - @pluv/types@0.25.2

## 0.25.1

### Patch Changes

- Updated dependencies [3925f7c]
    - @pluv/io@0.25.1
    - @pluv/types@0.25.1

## 0.25.0

### Minor Changes

- 9db06ba: Added new package.

### Patch Changes

- Updated dependencies [4e078ca]
- Updated dependencies [f556d30]
- Updated dependencies [9db06ba]
    - @pluv/io@0.25.0
    - @pluv/types@0.25.0
