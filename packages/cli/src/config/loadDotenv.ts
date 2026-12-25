import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import dotenv from "dotenv";
import { findEnvRoot } from "./findEnvRoot";

export type LoadDotenvOptions = {
    /** Extra dotenv file. Overrides `.env` and `.env.local`. The shell still wins. */
    envFile?: string;
};

const readEnvFile = (filePath: string): Record<string, string> => {
    if (!existsSync(filePath)) return {};

    return dotenv.parse(readFileSync(filePath));
};

const readRequiredEnvFile = (filePath: string): Record<string, string> => {
    if (!existsSync(filePath)) {
        throw new Error(`Env file not found: ${filePath}`);
    }

    return dotenv.parse(readFileSync(filePath));
};

const readDirEnv = (dir: string): Record<string, string> => {
    return {
        ...readEnvFile(resolve(dir, ".env")),
        ...readEnvFile(resolve(dir, ".env.local")),
    };
};

/**
 * Load project env files into this process before config or hosted API calls.
 * Root `.env` / `.env.local` load first, then the config directory, then `--env-file`.
 * Variables already set in the shell are never overwritten.
 */
export const loadDotenv = (cwd: string, options: LoadDotenvOptions = {}): void => {
    const configDir = resolve(cwd);
    const root = findEnvRoot(configDir);
    const merged = {
        ...readDirEnv(root),
        ...(root === configDir ? {} : readDirEnv(configDir)),
        ...(options.envFile ? readRequiredEnvFile(resolve(configDir, options.envFile)) : {}),
    };

    for (const [key, value] of Object.entries(merged)) {
        if (process.env[key] !== undefined) continue;

        process.env[key] = value;
    }
};
