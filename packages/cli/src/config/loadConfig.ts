import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { prettifyError, type ZodError } from "zod";
import {
    DEFAULT_ENTRY,
    ZodPluvConfig,
    ZodPluvConfigFile,
    type PluvConfig,
    type PluvConfigFile,
} from "../schemas";
import { isObject } from "../lib/isObject";
import { assertTypeScriptEntry } from "../lib/typescriptEntry";
import { loadDotenv } from "./loadDotenv";
import { resolvePluvConfigInternal } from "./resolvePluvConfigInternal";

const CONFIG_NAMES = [
    "pluv.config.ts",
    "pluv.config.mts",
    "pluv.config.js",
    "pluv.config.mjs",
    "pluv.config.json",
] as const;

const schemaError = (error: ZodError, filePath?: string): Error => {
    const text = prettifyError(error).trim();

    return new Error(filePath ? `${filePath}\n${text}` : text);
};

const parseConfigFile = (value: unknown, filePath: string): PluvConfigFile => {
    const parsed = ZodPluvConfigFile.safeParse(value);

    if (!parsed.success) throw schemaError(parsed.error, filePath);

    return parsed.data;
};

export const findConfigFile = (cwd: string): string | null => {
    const name = CONFIG_NAMES.find((candidate) => existsSync(resolve(cwd, candidate)));

    return name ? resolve(cwd, name) : null;
};

const loadConfigFile = async (cwd: string): Promise<PluvConfigFile | null> => {
    const filePath = findConfigFile(cwd);

    if (!filePath) return null;

    const loaded: unknown = filePath.endsWith(".json")
        ? parseJsonConfig(filePath, await readFile(filePath, "utf8"))
        : ((await import(pathToFileURL(filePath).href)) as { default?: unknown }).default;

    if (isObject(loaded) && "entry" in loaded) {
        const entry = (loaded as { entry?: unknown }).entry;

        if (typeof entry === "string") assertTypeScriptEntry(cwd, entry);
    }

    return parseConfigFile(loaded, filePath);
};

const parseJsonConfig = (filePath: string, text: string): unknown => {
    try {
        return JSON.parse(text) as unknown;
    } catch {
        throw new Error(`${filePath} is not valid JSON.`);
    }
};

export type DevFlags = {
    entry?: string;
    /** Extra dotenv file from `--env-file`. */
    envFile?: string;
    /** Skip the `pluv build` typecheck for this run. */
    noTypecheck?: boolean;
    port?: number;
};

export type ResolvedDevConfig = {
    config: PluvConfig;
    /** Set when no `pluv.config` file exists. */
    warning: string | null;
};

const MISSING_CONFIG_WARNING = "No pluv.config.ts was found. Defaults will be used.";

/** Merge CLI flags over `pluv.config.ts`. */
export const resolveDevConfig = async (
    cwd: string,
    flags: DevFlags,
): Promise<ResolvedDevConfig> => {
    loadDotenv(cwd, { envFile: flags.envFile });

    const file = await loadConfigFile(cwd);
    const entry = flags.entry ?? file?.entry ?? (file ? undefined : DEFAULT_ENTRY);

    if (typeof entry === "string") assertTypeScriptEntry(cwd, entry);

    const parsed = ZodPluvConfig.safeParse({
        distDir: file?.distDir,
        entry,
        env: file?.env,
        organization: file?.organization,
        port: flags.port ?? file?.port,
        project: file?.project,
        typescript: {
            ignoreBuildErrors:
                flags.noTypecheck === true || file?.typescript?.ignoreBuildErrors === true,
        },
        "~": resolvePluvConfigInternal(file?.["~"]),
    });

    if (!parsed.success) throw schemaError(parsed.error);

    const config = {
        ...parsed.data,
        entry: resolve(cwd, parsed.data.entry),
        distDir: resolve(cwd, parsed.data.distDir),
    };

    return {
        config,
        warning: file ? null : MISSING_CONFIG_WARNING,
    };
};
