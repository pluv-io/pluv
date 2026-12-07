import { defineConfig } from "tsdown";

export default defineConfig({
    format: ["esm"],
    dts: true,
    outDir: "dist",
    entry: {
        index: "src/index.ts",
        schema: "src/schema-package.ts",
    },
    target: "esnext",
    sourcemap: true,
    clean: true,
    exports: {
        all: true,
    },
});
