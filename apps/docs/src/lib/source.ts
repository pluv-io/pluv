import { loader } from "fumadocs-core/source";
import { metaSchema, pageSchema } from "fumadocs-core/source/schema";
import { defineDocs } from "fumadocs-mdx/macro";
import { docsRoute } from "./shared";

const docs = defineDocs({
    dir: "content/docs",
    docs: {
        schema: pageSchema,
    },
    meta: {
        schema: metaSchema,
    },
});

export const docsClient = docs.client();

export const source = loader(docs.toFumadocsSource(), {
    baseUrl: docsRoute,
});
