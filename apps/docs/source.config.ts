import { defineConfig } from "fumadocs-mdx/config";
import { remarkMermaid } from "./src/lib/remark-mermaid";

export default defineConfig({
    mdxOptions: {
        remarkPlugins: [remarkMermaid],
        remarkNpmOptions: {
            persist: {
                id: "package-manager",
            },
        },
    },
});
