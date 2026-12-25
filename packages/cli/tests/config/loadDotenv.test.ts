import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadDotenv } from "../../src/config/loadDotenv";

const key = "PLUV_API_TOKEN";
const extra = "PLUVIO_TEST_ENV_FILE";

afterEach(() => {
    delete process.env[key];
    delete process.env[extra];
});

describe("loadDotenv", () => {
    it("loads PLUV_API_TOKEN from .env when unset in the shell", async () => {
        const cwd = await mkdtemp(join(tmpdir(), "pluv-dotenv-"));

        try {
            await writeFile(join(cwd, ".env"), `${key}=from-dotenv\n`);

            loadDotenv(cwd);

            expect(process.env[key]).toBe("from-dotenv");
        } finally {
            await rm(cwd, { recursive: true, force: true });
        }
    });

    it("lets .env.local override .env for the same key", async () => {
        const cwd = await mkdtemp(join(tmpdir(), "pluv-dotenv-"));

        try {
            await writeFile(join(cwd, ".env"), `${key}=from-dotenv\n`);
            await writeFile(join(cwd, ".env.local"), `${key}=from-local\n`);

            loadDotenv(cwd);

            expect(process.env[key]).toBe("from-local");
        } finally {
            await rm(cwd, { recursive: true, force: true });
        }
    });

    it("keeps a value already set in the shell", async () => {
        const cwd = await mkdtemp(join(tmpdir(), "pluv-dotenv-"));

        process.env[key] = "from-shell";

        try {
            await writeFile(join(cwd, ".env"), `${key}=from-dotenv\n`);

            loadDotenv(cwd);

            expect(process.env[key]).toBe("from-shell");
        } finally {
            await rm(cwd, { recursive: true, force: true });
        }
    });

    it("lets the config directory override the workspace root", async () => {
        const root = await mkdtemp(join(tmpdir(), "pluv-dotenv-root-"));
        const cwd = join(root, "app");

        try {
            await mkdir(cwd);
            await writeFile(join(root, "pnpm-workspace.yaml"), "packages:\n  - app\n");
            await writeFile(join(root, ".env"), `${key}=from-root\n${extra}=from-root\n`);
            await writeFile(join(cwd, ".env"), `${key}=from-config\n`);

            loadDotenv(cwd);

            expect(process.env[key]).toBe("from-config");
            expect(process.env[extra]).toBe("from-root");
        } finally {
            await rm(root, { recursive: true, force: true });
        }
    });

    it("lets --env-file override .env and .env.local", async () => {
        const cwd = await mkdtemp(join(tmpdir(), "pluv-dotenv-"));

        try {
            await writeFile(join(cwd, ".env"), `${key}=from-dotenv\n`);
            await writeFile(join(cwd, ".env.local"), `${key}=from-local\n`);
            await writeFile(join(cwd, ".env.production"), `${key}=from-flag\n`);

            loadDotenv(cwd, { envFile: ".env.production" });

            expect(process.env[key]).toBe("from-flag");
        } finally {
            await rm(cwd, { recursive: true, force: true });
        }
    });

    it("keeps a shell value when --env-file sets the same key", async () => {
        const cwd = await mkdtemp(join(tmpdir(), "pluv-dotenv-"));

        process.env[key] = "from-shell";

        try {
            await writeFile(join(cwd, ".env.production"), `${key}=from-flag\n`);

            loadDotenv(cwd, { envFile: ".env.production" });

            expect(process.env[key]).toBe("from-shell");
        } finally {
            await rm(cwd, { recursive: true, force: true });
        }
    });

    it("fails when --env-file is missing", async () => {
        const cwd = await mkdtemp(join(tmpdir(), "pluv-dotenv-"));

        try {
            expect(() => loadDotenv(cwd, { envFile: ".env.missing" })).toThrow(
                "Env file not found:",
            );
        } finally {
            await rm(cwd, { recursive: true, force: true });
        }
    });
});
