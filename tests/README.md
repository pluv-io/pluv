# Tests

`pnpm test` runs every suite through Turbo. Start with the slice that owns the change. The package map is [`AGENTS.md`](../AGENTS.md).

## Suites

| Command           | What it runs                                                | Needs                                                                                                                                    |
| ----------------- | ----------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm test:unit`  | Vitest in `tests/unit`                                      | Nothing extra. Redis tests use an in-memory client                                                                                       |
| `pnpm test:types` | `tsc --noEmit` in `tests/types`                             | A built workspace when declarations are missing                                                                                          |
| `pnpm test:e2e`   | Playwright in `tests/e2e`. Config starts every server below | Docker Redis for the node-redis server (`pnpm services:start`). `E2E_TEST_DATABASE_URL` and `pnpm db:push:neon` for the hosted Neon load |

Package-local tests also run under `pnpm test`: `packages/treaty`, `packages/crdt`, `packages/crdt-yjs`, `packages/crdt-loro`, and `packages/cli`.

`pnpm --filter pluv test` builds the CLI, then runs its Vitest suite. That suite includes `packages/cli/tests/dev/runDev.test.ts`, which starts `pluv dev` on a fixture, waits for the ready line, and connects a client. The room sees the config `env` map, keeps storage across an entry reload, and runs the reloaded procedure.

Playwright (`tests/e2e/playwright.config.ts`) starts:

| Server               | Port | Script                           |
| -------------------- | ---- | -------------------------------- |
| Next client          | 3100 | `pnpm dev:client`                |
| Loro on Node         | 3112 | `pnpm dev:loro:server:node`      |
| Noop CRDT on Node    | 3122 | `pnpm dev:noop:server:node`      |
| Yjs on Cloudflare    | 3101 | `pnpm dev:yjs:server:cloudflare` |
| Yjs on Node (SQLite) | 3102 | `pnpm dev:yjs:server:node`       |
| Yjs on Node + Redis  | 3103 | `pnpm dev:yjs:server:node-redis` |
| Yjs hosted facet     | 3104 | `pnpm dev:yjs:server:platform`   |

`pnpm services:start` brings up Redis on port 6379 and a Redis cluster. Stop with `pnpm services:stop`.

## Run one e2e cell

From `tests/e2e`:

| Script                            | Covers                                                                                             |
| --------------------------------- | -------------------------------------------------------------------------------------------------- |
| `pnpm test:noop:node`             | Presence with no CRDT                                                                              |
| `pnpm test:loro:node`             | Loro storage and presence on Node                                                                  |
| `pnpm test:yjs:node`              | Yjs on Node. Resets `dev.db` and pushes the SQLite schema first                                    |
| `pnpm test:yjs:node-redis`        | Yjs with Redis persistence. Needs `pnpm services:start`                                            |
| `pnpm test:yjs:cloudflare-sqlite` | In-process Durable Object. Runs `wrangler deploy --dry-run` first                                  |
| `pnpm test:yjs:platform`          | Hosted facet. Pushes the Neon schema, then loads a `platform-db-` room through `getInitialStorage` |

Editors are only on some cells: Slate on node, node-redis, and cloudflare-sqlite; Lexical and BlockNote on cloudflare-sqlite. Broadcast is on `yjs/node` only.

## What to run

| You changed                              | Run                                                                                                                                                                                                                                             |
| ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Room logic, storage delivery, sequencing | `tests/unit` `IORoom.*`, `roomEffects.test.ts`. Hosted delivery also: `platform.facet.test.ts` and, before you finish, `pnpm test:yjs:platform`                                                                                                 |
| Client sync, reconnect, treaty invoke    | `PluvRoom.storageSync.test.ts`, `PluvRoom.reconnect.test.ts`, `PluvRoom.protocol.test.ts`, `PluvRoom.treatyInvoke.test.ts`                                                                                                                      |
| A `$` event or treaty contract           | The unit protocol tests on both sides, plus `pnpm test:types` when the public types changed                                                                                                                                                     |
| Redis persistence                        | `PersistenceRedis.test.ts`. Real Redis: `pnpm test:yjs:node-redis`                                                                                                                                                                              |
| Cloudflare hibernation or DO storage     | `IORoom.hibernation.test.ts`, `CloudflarePlatform.persistence.test.ts`, then `pnpm test:yjs:cloudflare-sqlite`                                                                                                                                  |
| Node `ws` send                           | `NodeWebSocket.send.test.ts`. In-process Node e2e: `pnpm test:yjs:node`                                                                                                                                                                         |
| CRDT schema or hydrate                   | Package tests under `packages/crdt`, `packages/crdt-yjs`, and `packages/crdt-loro`, plus `IORoom.storageEdits.test.ts`, `IORoom.storageEdits.delivery.test.ts`, `IORoom.storageEdits.subscribe.test.ts`, and `IORoom.storageEdits.loro.test.ts` |
| An editor binding                        | The e2e cell that mounts that editor                                                                                                                                                                                                            |
| `pluv dev`                               | `pnpm --filter pluv test`                                                                                                                                                                                                                       |

Storage delivery and hosted rooms also need `yjs/platform` (the facet) and `yjs/cloudflare-sqlite` (Durable Object hibernation) when that path is part of the change. `yjs/node` covers the in-process Node server only.

The hosted Neon room name starts with `platform-db-` and includes a unique suffix, so it does not share a row with another test. Node loads its saved room from SQLite. Self-hosted Cloudflare loads its saved room from KV.
