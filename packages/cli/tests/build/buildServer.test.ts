import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildServer } from "../../src/commands/build/buildServer";

const roots: string[] = [];

const makeDir = async (): Promise<string> => {
    const dir = await mkdtemp(join(tmpdir(), "pluv-build-"));

    roots.push(dir);

    return dir;
};

afterEach(async () => {
    await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("buildServer", () => {
    it("emits the io server module", async () => {
        const cwd = await makeDir();

        await writeFile(join(cwd, "pluv.ts"), `export default { marker: "pluv-build-test" };\n`);

        const outfile = await buildServer({
            cwd,
            entry: join(cwd, "pluv.ts"),
            distDir: join(cwd, ".pluv"),
        });
        const text = await readFile(outfile, "utf8");

        expect(outfile).toBe(join(cwd, ".pluv/build/server.js"));
        expect(text).toContain("pluv-build-test");
        expect(text).not.toContain("RoomSupervisor");
    });

    it("writes build/server.js inside distDir", async () => {
        const cwd = await makeDir();

        await writeFile(join(cwd, "pluv.ts"), `export default { marker: "custom-output" };\n`);

        const outfile = await buildServer({
            cwd,
            entry: join(cwd, "pluv.ts"),
            distDir: join(cwd, "dist"),
        });
        const text = await readFile(outfile, "utf8");

        expect(outfile).toBe(join(cwd, "dist/build/server.js"));
        expect(text).toContain("custom-output");
    });

    it("bundles a package that only publishes main", async () => {
        const cwd = await makeDir();
        const pkg = join(cwd, "node_modules", "main-only-pkg");

        await mkdir(pkg, { recursive: true });
        await writeFile(
            join(pkg, "package.json"),
            JSON.stringify({ name: "main-only-pkg", main: "index.js" }),
        );
        await writeFile(join(pkg, "index.js"), `exports.marker = "from-main-only";\n`);
        await writeFile(
            join(cwd, "pluv.ts"),
            `import { marker } from "main-only-pkg";\nexport default { marker };\n`,
        );

        const outfile = await buildServer({
            cwd,
            entry: join(cwd, "pluv.ts"),
            distDir: join(cwd, ".pluv"),
        });
        const text = await readFile(outfile, "utf8");

        expect(text).toContain("from-main-only");
        expect(text).not.toMatch(/from\s+["']main-only-pkg["']/);
    });

    it("bundles a package that publishes exports", async () => {
        const cwd = await makeDir();
        const pkg = join(cwd, "node_modules", "exports-pkg");

        await mkdir(pkg, { recursive: true });
        await writeFile(
            join(pkg, "package.json"),
            JSON.stringify({
                name: "exports-pkg",
                type: "module",
                exports: { ".": "./index.js" },
            }),
        );
        await writeFile(join(pkg, "index.js"), `export const marker = "from-exports";\n`);
        await writeFile(
            join(cwd, "pluv.ts"),
            `import { marker } from "exports-pkg";\nexport default { marker };\n`,
        );

        const outfile = await buildServer({
            cwd,
            entry: join(cwd, "pluv.ts"),
            distDir: join(cwd, ".pluv"),
        });
        const text = await readFile(outfile, "utf8");

        expect(text).toContain("from-exports");
        expect(text).not.toMatch(/from\s+["']exports-pkg["']/);
    });

    it("keeps cloudflare:workers external", async () => {
        const cwd = await makeDir();

        await writeFile(
            join(cwd, "pluv.ts"),
            `import "cloudflare:workers";\nexport default { marker: "workers-external" };\n`,
        );

        const outfile = await buildServer({
            cwd,
            entry: join(cwd, "pluv.ts"),
            distDir: join(cwd, ".pluv"),
        });
        const text = await readFile(outfile, "utf8");

        expect(text).toContain("workers-external");
        expect(text).toMatch(/import\s+["']cloudflare:workers["']/);
    });
});
