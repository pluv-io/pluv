import { spawn, type ChildProcess } from "node:child_process";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { createServer as createHttpServer, type Server } from "node:http";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { ConnectionState, createClient } from "@pluv/client";
import { json } from "@pluv/crdt/schema";
import { y } from "@pluv/crdt-yjs/schema";
import { createIO } from "@pluv/io";
import { platformPluv } from "@pluv/platform";
import { createTreaty } from "@pluv/treaty";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";

const require = createRequire(join(import.meta.dirname, "../../package.json"));
const cliRoot = join(import.meta.dirname, "../..");
const cliEntry = join(cliRoot, "dist/cli.js");
const secret = "pluv-dev-e2e-secret";
const roomMarker = "from-dotenv";

const t = createTreaty({
    user: z.object({ id: z.string() }),
    presence: z.object({}),
    storage: y.schema({
        meta: y.yMap(json.string()),
    }),
});
const writeNote = t.procedure.storage.input(z.object({ text: z.string() })).resolve(() => {});
const stamp = t.procedure.storage.resolve(() => {});
const treaty = t.router({ writeNote, stamp });

const io = createIO().platform(platformPluv()).config({
    secret,
    treaty,
});
const ioServer = io.server({
    getInitialStorage: async () => null,
});

const roots: string[] = [];
const children: ChildProcess[] = [];
const servers: Server[] = [];

const delay = (ms: number): Promise<void> => {
    return new Promise((resolve) => {
        setTimeout(resolve, ms);
    });
};

const roomReady = (room: {
    getConnection: () => { state: string };
    getMyself: () => unknown;
    getStorageLoaded: () => boolean;
}): boolean => {
    return (
        room.getConnection().state === ConnectionState.Open &&
        room.getMyself() !== null &&
        room.getStorageLoaded()
    );
};

const waitFor = async (
    label: string,
    check: () => boolean | Promise<boolean>,
    timeoutMs: number,
    started = Date.now(),
): Promise<void> => {
    if (await check()) return;

    if (Date.now() - started >= timeoutMs) {
        throw new Error(`Timed out waiting for ${label}.`);
    }

    await delay(50);
    await waitFor(label, check, timeoutMs, started);
};

const freePort = async (): Promise<number> => {
    const server = createServer();

    await new Promise<void>((resolve, reject) => {
        server.listen(0, "127.0.0.1", () => resolve());
        server.on("error", reject);
    });

    const address = server.address();

    if (!address || typeof address === "string") {
        server.close();
        throw new Error("Could not allocate a port.");
    }

    const { port } = address;

    await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
    });

    return port;
};

const packageDir = (name: string): string => {
    return dirname(require.resolve(`${name}/package.json`));
};

const linkPackage = async (root: string, name: string): Promise<void> => {
    const target = join(root, "node_modules", name);

    await mkdir(dirname(target), { recursive: true });
    await symlink(packageDir(name), target, "dir");
};

const fixtureSource = (stampVersion: string): { treaty: string; io: string } => {
    return {
        treaty: `import { json } from "@pluv/crdt/schema";
import { y } from "@pluv/crdt-yjs/schema";
import { createTreaty } from "@pluv/treaty";
import { z } from "zod";

const t = createTreaty({
    user: z.object({ id: z.string() }),
    presence: z.object({}),
    storage: y.schema({
        meta: y.yMap(json.string()),
    }),
});

const writeNote = t.procedure.storage.input(z.object({ text: z.string() })).resolve(({ text }, { storage }) => {
    storage.meta.set("note", text);
});

const stamp = t.procedure.storage.resolve((_, { storage }) => {
    storage.meta.set("stamp", ${JSON.stringify(stampVersion)} + ":" + (process.env.ROOM_MARKER ?? ""));
});

export const treaty = t.router({ writeNote, stamp });
`,
        io: `import { createIO } from "@pluv/io";
import { platformPluv } from "@pluv/platform";
import { treaty } from "./treaty.ts";

const io = createIO().platform(platformPluv()).config({
    secret: ${JSON.stringify(secret)},
    treaty,
});

export const ioServer = io.server({
    getInitialStorage: async () => {
        if (process.env.ROOM_MARKER !== ${JSON.stringify(roomMarker)}) {
            throw new Error("ROOM_MARKER was " + String(process.env.ROOM_MARKER));
        }

        if (process.env.UNLISTED_DOTENV || process.env.SHELL_LEAK) {
            throw new Error("The room received env that config did not list.");
        }

        return null;
    },
});

export default ioServer;
`,
    };
};

const writeFixture = async (root: string, stampVersion: string): Promise<void> => {
    const source = fixtureSource(stampVersion);

    await mkdir(join(root, "src"), { recursive: true });
    await writeFile(join(root, "src/treaty.ts"), source.treaty);
    await writeFile(join(root, "src/io.ts"), source.io);
};

const writeTreaty = async (root: string, stampVersion: string): Promise<void> => {
    await writeFile(join(root, "src/treaty.ts"), fixtureSource(stampVersion).treaty);
};

const createFixture = async (): Promise<string> => {
    const root = await mkdtemp(join(tmpdir(), "pluv-dev-e2e-"));

    roots.push(root);
    await writeFixture(root, "v1");
    await writeFile(
        join(root, "pluv.config.mjs"),
        `export default {
    entry: "./src/io.ts",
    env: {
        ROOM_MARKER: process.env.ROOM_MARKER,
    },
};
`,
    );
    await writeFile(
        join(root, ".env"),
        `ROOM_MARKER=${roomMarker}
UNLISTED_DOTENV=should-not-reach-room
`,
    );

    await Promise.all(
        [
            "@pluv/io",
            "@pluv/platform",
            "@pluv/treaty",
            "@pluv/crdt-yjs",
            "@pluv/crdt",
            "zod",
            "yjs",
        ].map((name) => linkPackage(root, name)),
    );

    return root;
};

const listenAuthorize = async (): Promise<{ port: number; close: () => Promise<void> }> => {
    const server = createHttpServer((request, response) => {
        void (async () => {
            const url = new URL(request.url ?? "/", "http://127.0.0.1");
            const room = url.searchParams.get("room") ?? "";
            const token = await io.createToken({ room, user: { id: "ada" } });

            response.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
            response.end(token);
        })().catch((error: unknown) => {
            response.writeHead(500, { "content-type": "text/plain; charset=utf-8" });
            response.end(error instanceof Error ? error.message : "authorize failed");
        });
    });

    servers.push(server);

    const port = await freePort();

    await new Promise<void>((resolve, reject) => {
        server.listen(port, "127.0.0.1", () => resolve());
        server.on("error", reject);
    });

    return {
        port,
        close: () =>
            new Promise((resolve, reject) => {
                server.close((error) => (error ? reject(error) : resolve()));
            }),
    };
};

const startDev = async (
    cwd: string,
    port: number,
): Promise<{ logs: () => string; stop: () => Promise<void> }> => {
    const child = spawn(
        process.execPath,
        [
            "--experimental-ffi",
            "--disable-warning=ExperimentalWarning",
            "--",
            cliEntry,
            "dev",
            "--port",
            String(port),
        ],
        {
            cwd,
            detached: true,
            env: {
                ...process.env,
                SHELL_LEAK: "should-not-reach-room",
            },
            stdio: ["ignore", "pipe", "pipe"],
        },
    );

    children.push(child);

    let output = "";
    const append = (chunk: Buffer): void => {
        output += chunk.toString();
    };

    child.stdout?.on("data", append);
    child.stderr?.on("data", append);

    const stop = async (): Promise<void> => {
        if (child.pid && child.exitCode === null) {
            try {
                process.kill(-child.pid, "SIGINT");
            } catch {
                child.kill("SIGINT");
            }
        }

        await waitFor(
            "pluv dev to exit",
            () => child.exitCode !== null || child.signalCode !== null,
            10_000,
        ).catch(() => {
            if (child.pid) {
                try {
                    process.kill(-child.pid, "SIGKILL");
                } catch {
                    child.kill("SIGKILL");
                }
            }
        });
    };

    try {
        await waitFor(
            "pluv dev ready",
            () => output.includes(`ready    ws://127.0.0.1:${port}/`),
            45_000,
        );
        await waitFor(
            "wrangler to accept connections",
            async () => {
                try {
                    const response = await fetch(`http://127.0.0.1:${port}/`);

                    return response.status === 404 || response.ok;
                } catch {
                    return false;
                }
            },
            45_000,
        );
    } catch (error) {
        await stop();
        throw new Error(
            `${error instanceof Error ? error.message : "pluv dev failed"}\n${output}`,
            {
                cause: error,
            },
        );
    }

    return { logs: () => output, stop };
};

afterEach(async () => {
    await Promise.all(
        children.splice(0).map(async (child) => {
            if (!child.pid || child.exitCode !== null) return;

            try {
                process.kill(-child.pid, "SIGKILL");
            } catch {
                child.kill("SIGKILL");
            }
        }),
    );
    await Promise.all(
        servers.splice(0).map(
            (server) =>
                new Promise<void>((resolve) => {
                    server.close(() => resolve());
                }),
        ),
    );
    await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("pluv dev", () => {
    it("serves a room, copies config env, and reloads the entry", async () => {
        const cwd = await createFixture();
        const port = await freePort();
        const auth = await listenAuthorize();
        const roomName = `dev-e2e-${crypto.randomUUID()}`;
        const dev = await startDev(cwd, port);
        const client = createClient<typeof ioServer>().config({
            authEndpoint: ({ room: roomId }) =>
                `http://127.0.0.1:${auth.port}/authorize?room=${roomId}`,
            treaty,
            wsEndpoint: ({ room: roomId }) => `ws://127.0.0.1:${port}/api/pluv/room/${roomId}`,
            initialStorage: { meta: {} },
        });
        const room = client.createRoom(roomName, { initialPresence: {} });

        try {
            await room.connect();
            await waitFor("the room to load", () => roomReady(room), 20_000);

            await room.server.storage.stamp({});
            await waitFor(
                "the first stamp",
                () => room.storage.getData()?.meta.stamp === `v1:${roomMarker}`,
                10_000,
            );

            await room.server.storage.writeNote({ text: "kept-across-reload" });
            await waitFor(
                "the note write",
                () => room.storage.getData()?.meta.note === "kept-across-reload",
                10_000,
            );
            await delay(1_500);

            await writeTreaty(cwd, "v2");
            await waitFor(
                "the rebuilt bundle",
                async () => {
                    const bundle = await readFile(
                        join(cwd, ".pluv/dev/generated/server.bundle.txt"),
                        "utf8",
                    ).catch(() => "");

                    return bundle.includes("v2:");
                },
                20_000,
            );
            await waitFor(
                "the room module reload",
                () =>
                    dev.logs().includes("Reloaded the room module.") &&
                    dev.logs().includes("Local server updated and ready"),
                20_000,
            );

            const reloadedClient = createClient<typeof ioServer>().config({
                authEndpoint: ({ room: roomId }) =>
                    `http://127.0.0.1:${auth.port}/authorize?room=${roomId}`,
                treaty,
                wsEndpoint: ({ room: roomId }) => `ws://127.0.0.1:${port}/api/pluv/room/${roomId}`,
                initialStorage: { meta: {} },
            });
            const reloaded = reloadedClient.createRoom(roomName, { initialPresence: {} });

            await reloaded.connect();
            await waitFor("the room after reload", () => roomReady(reloaded), 20_000);
            await waitFor(
                "storage after reload",
                () => reloaded.storage.getData()?.meta.note === "kept-across-reload",
                10_000,
            );

            await reloaded.server.storage.stamp({});
            await waitFor(
                "the reloaded stamp",
                () => reloaded.storage.getData()?.meta.stamp === `v2:${roomMarker}`,
                10_000,
            );

            expect(reloaded.storage.getData()?.meta.note).toBe("kept-across-reload");
            await reloaded.disconnect();
        } catch (error) {
            throw new Error(
                `${error instanceof Error ? error.message : "pluv dev test failed"}\n${dev.logs()}`,
                { cause: error },
            );
        } finally {
            await room.disconnect();
            await dev.stop();
            await auth.close();
        }
    }, 120_000);
});
