import { json } from "@pluv/crdt/schema";
import { y } from "@pluv/crdt-yjs/schema";
import { createTreaty } from "@pluv/treaty";
import { z } from "zod";

export const treaty = createTreaty({
    user: z.object({
        id: z.string(),
        name: z.string(),
    }),
    presence: z.object({
        count: z.number(),
    }),
    storage: y.schema({
        messages: y.yArray(y.yMap(json.string())),
        slate: y.yXmlText(),
    }),
});
