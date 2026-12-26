/** Shared esbuild options for workerd room, server, and dev bundles. */
export const workerdEsbuild = {
    bundle: true,
    format: "esm" as const,
    platform: "neutral" as const,
    target: "esnext" as const,
    conditions: ["workerd", "worker", "import"],
    mainFields: ["module", "main"],
    logLevel: "silent" as const,
};
