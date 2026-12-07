import { json } from "@pluv/crdt/schema";
import { yjs } from "@pluv/crdt-yjs";
import { y } from "@pluv/crdt-yjs/schema";
import { createTreaty } from "@pluv/treaty";
import { z } from "zod";

const t = createTreaty({
    user: z.object({
        id: z.string(),
        name: z.string(),
    }),
    presence: z.object({
        count: z.number(),
    }),
    storage: y.schema({
        messages: y.yArray(y.yMap(json.string())),
    }),
});

const increment = t.procedure.presence.resolve((_input, { presence }) => ({
    count: presence.count + 1,
}));

const addMessage = t.procedure.storage
    .input(z.object({ message: z.string(), name: z.string() }))
    .resolve(({ message, name }, { storage }) => {
        storage.messages.push([
            yjs.yMap([
                ["message", message],
                ["name", name],
            ]),
        ]);
    });

export const treaty = t.router({ addMessage, increment });
