import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { findEnvRoot } from "../../src/config/findEnvRoot";

const roots: string[] = [];

const makeDir = async (): Promise<string> => {
    const dir = await mkdtemp(join(tmpdir(), "pluv-env-root-"));

    roots.push(dir);

    return dir;
};

afterEach(async () => {
    await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("findEnvRoot", () => {
    it("returns cwd when no workspace or git root is found", async () => {
        const cwd = await makeDir();

        expect(findEnvRoot(cwd)).toBe(cwd);
    });

    it("walks up to a pnpm workspace root", async () => {
        const root = await makeDir();
        const cwd = join(root, "apps", "rooms");

        await mkdir(cwd, { recursive: true });
        await writeFile(join(root, "pnpm-workspace.yaml"), "packages:\n  - apps/*\n");

        expect(findEnvRoot(cwd)).toBe(root);
    });

    it("walks up to a git root", async () => {
        const root = await makeDir();
        const cwd = join(root, "app");

        await mkdir(cwd, { recursive: true });
        await mkdir(join(root, ".git"));

        expect(findEnvRoot(cwd)).toBe(root);
    });

    it("walks up to a package.json workspaces root", async () => {
        const root = await makeDir();
        const cwd = join(root, "packages", "cli");

        await mkdir(cwd, { recursive: true });
        await writeFile(join(root, "package.json"), JSON.stringify({ workspaces: ["packages/*"] }));

        expect(findEnvRoot(cwd)).toBe(root);
    });
});
