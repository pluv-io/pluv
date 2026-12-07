import { defineConfig } from "tsdown";

export default defineConfig({
    entry: { browser: "src/index.ts", schema: "src/schema-package.ts" },
    format: ["esm"],
    target: "esnext",
    sourcemap: true,
    dts: true,
    outDir: "dist",
    clean: true,
});
