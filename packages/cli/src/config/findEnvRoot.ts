import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const hasWorkspaces = (dir: string): boolean => {
    const filePath = join(dir, "package.json");

    if (!existsSync(filePath)) return false;

    try {
        const parsed: unknown = JSON.parse(readFileSync(filePath, "utf8"));

        return (
            typeof parsed === "object" &&
            parsed !== null &&
            "workspaces" in parsed &&
            parsed.workspaces != null
        );
    } catch {
        return false;
    }
};

const isEnvRoot = (dir: string): boolean => {
    return (
        existsSync(join(dir, "pnpm-workspace.yaml")) ||
        existsSync(join(dir, ".git")) ||
        hasWorkspaces(dir)
    );
};

/**
 * Directory whose `.env` files are the shared defaults.
 * Walks up from `cwd` to a workspace or git root. If none is found, `cwd` is the root.
 */
export const findEnvRoot = (cwd: string): string => {
    const start = resolve(cwd);
    let dir = start;

    for (;;) {
        if (isEnvRoot(dir)) return dir;

        const parent = dirname(dir);

        if (parent === dir) return start;

        dir = parent;
    }
};
