import { createIO, type RoomSessionManager } from "@pluv/io";
import { platformNode } from "@pluv/platform-node";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { treaty } from "../../../pluv-io/yjs/treaty";
import { db } from "../../../db";
import { room } from "../../../db/schema";

const PLUV_AUTH_SECRET = "secret123";

export const io = createIO().platform(platformNode()).config({
    secret: PLUV_AUTH_SECRET,
    treaty,
    debug: true,
});

const router = io.router({
    sendMessage: io.procedure
        .input(z.object({ message: z.string() }))
        .broadcast(({ message }) => ({ receiveMessage: { message } })),
    doubleNumber: io.procedure
        .input(z.object({ value: z.number() }))
        .self(({ value }) => ({ doubledNumber: { value: value * 2 } })),
    subtract5: io.procedure
        .input(z.object({ value: z.number() }))
        .broadcast(({ value }) => ({ subtractedNumber: { value: value - 5 } }))
        .self(({ value }) => ({ doubledNumber: { value: (value - 5) * 2 } })),
});

export const ioRooms = new Map<string, RoomSessionManager>();
export const ioServer = io.server({
    router,
    getInitialStorage: async ({ room: name }) => {
        if (name !== "e2e-node-storage-saved") return null;

        const row = await db
            .select()
            .from(room)
            .where(eq(room.name, name))
            .then((rows) => rows[0]);
        const storage = row?.storage ?? null;

        return storage;
    },
    onStorageDestroyed: async ({ room: name, encodedState: storage }) => {
        if (name !== "e2e-node-storage-saved") return;

        db.insert(room)
            .values({ name, storage })
            .onConflictDoUpdate({ target: room.name, set: { storage } })
            .run();
    },
    onRoomDestroyed: (event) => {
        ioRooms.delete(event.room);
    },
});
