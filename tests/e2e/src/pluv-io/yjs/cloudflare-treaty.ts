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
        blocknote: z.any().default({}),
        count: z.number(),
        lexical: z.any().default({}),
    }),
    storage: y.schema({
        blocknote: y.yXmlFragment(),
        messages: y.yArray(y.yMap(json.string())),
        root: y.yXmlText(),
        slate: y.yXmlText(),
    }),
});
