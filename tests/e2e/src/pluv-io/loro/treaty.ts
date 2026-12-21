import { json } from "@pluv/crdt/schema";
import { l } from "@pluv/crdt-loro/schema";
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
    storage: l.schema({
        messages: l.loroList(
            l.loroMap({
                message: json.string(),
                name: json.string(),
            }),
        ),
    }),
});
