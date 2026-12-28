# Maintainer map

Use this when you are changing packages and need to know which one owns the behavior. User-facing guides live in `apps/docs/content/docs/` on your checkout. Prefer those files over [docs.pluv.io](https://docs.pluv.io/docs) when behavior must match the branch you are on.

Longer maps:

- Server rooms, sockets, hosted facets: [`packages/io/ARCHITECTURE.md`](packages/io/ARCHITECTURE.md)
- Client connect, sync, and reconnect: [`packages/client/ARCHITECTURE.md`](packages/client/ARCHITECTURE.md)
- Which tests to run: [`tests/README.md`](tests/README.md)

## Packages

| Package                                              | What it owns                                                                                                              |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `@pluv/io`                                           | The room, the session manager, and the adapter contracts (`AbstractPlatform`, `AbstractPersistence`, `AbstractWebSocket`) |
| `@pluv/platform`                                     | The hosted path: `RoomFacet`, `platformPluv`, and RPC delivery back to the supervisor                                     |
| `@pluv/platform-node`                                | In-process Node `ws` adapter (`NodePlatform`)                                                                             |
| `@pluv/platform-cloudflare`                          | In-process Durable Object adapter (`CloudflarePlatform`): hibernation and the `$ping` auto-response                       |
| `@pluv/client`                                       | The browser (or runtime) connection. `PluvRoom` owns the socket and the protocol                                          |
| `@pluv/treaty`                                       | The shared schema and procedures. No sockets                                                                              |
| `@pluv/types`                                        | Wire records (`BaseClientEventRecord`, `BaseIOEventRecord` in `packages/types/src/pluv/shared.ts`) and shared types       |
| `@pluv/crdt`                                         | Schema nodes and `AbstractCrdtDocFactory`, including the noop doc. No Yjs or Loro                                         |
| `@pluv/crdt-yjs`, `@pluv/crdt-loro`                  | Doc factories and hydrate for one library                                                                                 |
| `@pluv/persistence-redis`                            | `AbstractPersistence` on Redis, for Node                                                                                  |
| `@pluv/persistence-cloudflare-transactional-storage` | `AbstractPersistence` on Durable Object storage                                                                           |
| `@pluv/react`                                        | `createBundle` over `@pluv/client`. Hooks stay thin. Reads live on `storage`, procedures on `useTreaty`                   |
| `@pluv/addon-indexeddb`                              | Optional client `StorageStore` that keeps local updates across reloads                                                    |
| `pluv` (`packages/cli`)                              | User commands (`dev`, `build`, `deploy`, login, env) and, separately, the room supervisor in `packages/cli/src/room`      |

`apps/docs` is the documentation site. `apps/sandbox` is a local app. `tests/unit`, `tests/types`, and `tests/e2e` are the suites in [`tests/README.md`](tests/README.md).

## Names that look alike

`@pluv/platform-cloudflare` is the user's own Worker. The room and the sockets share one isolate. Hibernation and the Durable Object `$ping` auto-response live here.

`@pluv/platform` is the CLI hosted split. Sockets and `RoomSessionManager` stay on the supervisor Durable Object (`packages/cli/src/room/supervisor.ts`). The document and treaty run on the user facet (`RoomFacet`). `SessionRoom["~"]` is the only room entry point from the session manager. On that supervisor, `SessionRoom.treaty` is a stub. Procedure parsing happens on the facet.

`@pluv/platform-node` is the in-process Node adapter. It is the same shape as a Cloudflare Worker without facets: one isolate holds the room and the sockets.

The `pluv` CLI has two jobs. Command behavior (dev, build, deploy, login, env files) is the MDX in `apps/docs/content/docs/guides/cli/`. The process that accepts room WebSockets is `packages/cli/src/room`, and that follows [`packages/io/ARCHITECTURE.md`](packages/io/ARCHITECTURE.md).

## CRDT layering

`@pluv/io` and `@pluv/client` apply encoded updates through `CrdtDocLike`. Yjs and Loro stay inside `@pluv/crdt-yjs` and `@pluv/crdt-loro`.

| You are changing                             | Look at                                                                                               |
| -------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Schema kinds shared by every library         | `packages/crdt/src/schema`                                                                            |
| Yjs or Loro document bytes, sync, or hydrate | `packages/crdt-yjs` or `packages/crdt-loro` (`src/schema/hydrate.ts`, `src/doc`)                      |
| How the client applies those bytes           | `packages/client/src/CrdtManager.ts`                                                                  |
| How the server stores those bytes            | `packages/io/src/StorageSnapshot.ts` and [`packages/io/ARCHITECTURE.md`](packages/io/ARCHITECTURE.md) |

Loro picks a different build per runtime. That table is in [`packages/crdt-loro/README.md`](packages/crdt-loro/README.md).

A schema change moves the kinds in `@pluv/crdt` and the hydrate path in both implementation packages.

## Files that move together

A change that typechecks in one package is often incomplete. Update every row that applies.

### Built-in `$` event

Names starting with `$` are protocol. App events use a normal name on `PluvRouter`.

| Piece          | Where                                                                                   |
| -------------- | --------------------------------------------------------------------------------------- |
| Payload shape  | `BaseClientEventRecord` and `BaseIOEventRecord` in `packages/types/src/pluv/shared.ts`  |
| Server handler | `packages/io/src/createSessionRouter.ts` or `packages/io/src/createStorageRouter.ts`    |
| Client handler | `packages/client/src/PluvRoom.ts` (`_onMessage`)                                        |
| Tests          | `tests/unit/src/IORoom.protocol.test.ts` and `tests/unit/src/PluvRoom.protocol.test.ts` |

The event list and the hosted delivery rules are in [`packages/io/ARCHITECTURE.md`](packages/io/ARCHITECTURE.md). The client state machine is in [`packages/client/ARCHITECTURE.md`](packages/client/ARCHITECTURE.md).

### Treaty procedure

| Piece                        | Where                                                                                                                                               |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Contract, input parsing      | `packages/treaty`                                                                                                                                   |
| Apply and commit on the room | `packages/io/src/IORoom.ts` (`_applyStorageProcedure`, `_commitLoadedStorage`)                                                                      |
| Client invoke                | `packages/client/src/createNamedProcedureProxy.ts`, `PluvRoom.treaty`, `PluvRoom` server-procedure helpers                                          |
| Hosted                       | `packages/platform/src/RoomFacet.ts`. The supervisor must pass the payload to `room["~"]`, because `SessionRoom.treaty` on the supervisor is a stub |
| Call timing                  | `apps/docs/content/docs/architecture/treaty-procedures.mdx`                                                                                         |

### Persistence method

`AbstractPersistence` in `packages/io/src/AbstractPersistence.ts`, then both adapters:

- `packages/persistence-redis`
- `packages/persistence-cloudflare-transactional-storage`

Also update `tests/unit/src/__utils__/TestPersistence.ts` and the adapter unit tests.

`NodePlatform` and `CloudflarePlatform` call `persistence.initialize(roomContext)` and keep the return value. Redis and the Cloudflare transactional adapter return a new instance from `initialize`. The in-memory `Persistence` in `@pluv/io` returns itself.

### Platform behavior

`AbstractPlatform` in `packages/io/src/AbstractPlatform.ts`, then:

- `packages/platform-node/src/NodePlatform.ts`
- `packages/platform-cloudflare/src/CloudflarePlatform.ts`
- `packages/platform/src/PluvPlatform.ts` when the hosted supervisor is affected

`createIO().platform(...)` returns a new platform instance every time. On Cloudflare, `$ping` and `$pong` are answered by the Durable Object auto-response in `CloudflarePlatform` before the room runs. `platform.keepAlive` keeps the isolate up for snapshots, retries, and listener promises.

### Storage edit listener

The practical guide is `apps/docs/content/docs/guides/storage/edits.mdx`. The user-facing delivery rules are `apps/docs/content/docs/architecture/storage-edits.mdx`. The failure windows are in [`packages/io/ARCHITECTURE.md`](packages/io/ARCHITECTURE.md). The listener type is `onStorageEdits` in `packages/io/src/types.ts`. The app sets it on `io.server()`. Another listener may also call `storageEdits.subscribe` before `createRoom`. That subscriber list lives in `packages/io/src/ServerStorageEdits.ts`. The room tests are `tests/unit/src/IORoom.storageEdits.test.ts`, `tests/unit/src/IORoom.storageEdits.delivery.test.ts`, `tests/unit/src/IORoom.storageEdits.subscribe.test.ts`, and `tests/unit/src/IORoom.storageEdits.loro.test.ts`.

### Storage state read

The host asks a live room for the encoded document, state vector, and covered edit `seq`. The host method is `readStorageState` on `RoomSessionManager`. It waits on `_storageWrites` and runs on `SerialQueue`, then calls `readStorageState` on `IORoomInternal` in `packages/io/src/types.ts`. `StorageEdits.readState` flushes admitted edits and computes that `seq`. `@pluv/platform` `RoomFacet` forwards the same call. Hosted CLI forwarding lives in `packages/cli/src/room/facet.ts` and `packages/cli/src/room/supervisor.ts`. Tests are `tests/unit/src/IORoom.storageState.test.ts`, `tests/unit/src/IORoom.storageState.loro.test.ts`, and `tests/unit/src/coveredSeq.test.ts`.

### CRDT schema

Kinds in `packages/crdt/src/schema`. Hydrate in `packages/crdt-yjs/src/schema/hydrate.ts` and `packages/crdt-loro/src/schema/hydrate.ts`. Encoded updates stay on `CrdtDocLike`. Leave Yjs and Loro imports in those two packages.

Yjs schema storage inference lives in `packages/crdt-yjs/src/schema/nodes.ts` and uses the type overlays in `packages/crdt-yjs/src/schema/types.ts`. Those overlays keep runtime shares native and type `toJSON()` from the schema.

Loro schema storage inference lives in `packages/crdt-loro/src/schema/nodes.ts` and uses the type overlays in `packages/crdt-loro/src/schema/types.ts`. Those overlays keep runtime containers native and type `toJSON()` from the schema. `l.loroMap` takes `json.record(...)` for a dictionary, including nested containers, or a closed object shape. `json.record` may hold CRDT nodes; `json.array` and `json.object` stay JSON-only. Hydrate and `fromJSON` in `packages/crdt-loro/src/schema` handle those forms.
