import { createIO } from "@pluv/io";
import { platformPluv } from "@pluv/platform";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { createNeonDb, isPlatformDatabaseRoom, readDatabaseUrl, room } from "../../../db/neon";
import { treaty } from "../../../pluv-io/yjs/platform-treaty";
import { NeonRoomPersistence } from "./neon-persistence";

const PLUV_AUTH_SECRET = "secret123";

export const io = createIO()
    .platform(platformPluv({ persistence: new NeonRoomPersistence() }))
    .config({
        secret: PLUV_AUTH_SECRET,
        treaty,
        limits: { maxConnections: 8 },
    });

const router = io.router({
    SEND_MESSAGE: io.procedure
        .input(z.object({ message: z.string() }))
        .broadcast(({ message }) => ({ RECEIVE_MESSAGE: { message } })),
    SEND_SLOW_MESSAGE: io.procedure
        .input(z.object({ message: z.string() }))
        .broadcast(async ({ message }) => {
            await new Promise((resolve) => {
                setTimeout(resolve, 500);
            });

            return { RECEIVE_SLOW_MESSAGE: { message } };
        }),
});

export const ioServer = io.server({
    getInitialStorage: async ({ room: name }) => {
        if (!isPlatformDatabaseRoom(name)) return null;

        const url = readDatabaseUrl(process.env);

        if (!url) throw new Error("E2E_TEST_DATABASE_URL is required for platform-db rooms.");

        const row = await createNeonDb(url)
            .select()
            .from(room)
            .where(eq(room.name, name))
            .then((rows) => rows[0]);

        return row?.storage ?? null;
    },
    onStorageDestroyed: async ({ encodedState, room: name }) => {
        if (!isPlatformDatabaseRoom(name)) return;

        const url = readDatabaseUrl(process.env);

        if (!url) throw new Error("E2E_TEST_DATABASE_URL is required for platform-db rooms.");

        await createNeonDb(url)
            .insert(room)
            .values({ name, storage: encodedState })
            .onConflictDoUpdate({ target: room.name, set: { storage: encodedState } });
    },
    router,
});

export default ioServer;
