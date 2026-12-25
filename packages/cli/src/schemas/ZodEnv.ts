import { z } from "zod";

export const ZodEnv = z.record(
    z.string().min(1, { error: "env keys must not be empty." }),
    z.string({
        error: (issue) =>
            issue.input === undefined
                ? "env values must be strings. An unset process.env value cannot be mapped."
                : "env values must be strings.",
    }),
);
