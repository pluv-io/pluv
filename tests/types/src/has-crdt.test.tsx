import { createClient } from "@pluv/client";
import { json } from "@pluv/crdt/schema";
import { y } from "@pluv/crdt-yjs/schema";
import { createIO } from "@pluv/io";
import { platformCloudflare } from "@pluv/platform-cloudflare";
import { createTreaty } from "@pluv/treaty";
import { z } from "zod";

const treaty = createTreaty({
    user: z.object({ id: z.string() }),
    storage: y.schema({
        messages: y.yArray(json.string()),
    }),
});

const io = createIO().platform(platformCloudflare()).config({
    secret: "test-secret",
    treaty,
});

// @ts-expect-error
const ioServer = io.server();
// @ts-expect-error
io.server({});

io.server({
    getInitialStorage: () => null,
});

createClient<typeof ioServer>().config({
    authEndpoint: () => "",
    treaty,
    initialStorage: {
        messages: [],
    },
});

// @ts-expect-error authEndpoint is required
createClient<typeof ioServer>().config({
    treaty,
});
