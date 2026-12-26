import { z } from "zod";

const omitUndefinedEnv = (env: Record<string, string | undefined>): Record<string, string> => {
    const next: Record<string, string> = {};

    for (const [key, value] of Object.entries(env)) {
        if (value === undefined) continue;

        next[key] = value;
    }

    return next;
};

/** Room env map. `process.env` values may be undefined; those keys are left off. */
export const ZodEnv = z
    .record(
        z.string().min(1, { error: "env keys must not be empty." }),
        z.union([z.string(), z.undefined()], {
            error: "env values must be strings or undefined.",
        }),
    )
    .transform(omitUndefinedEnv);
