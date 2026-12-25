import { Flag } from "effect/cli";

/** Extra dotenv file for this run. Shared by every `pluv` command. */
export const envFileFlag = () => {
    return Flag.String("env-file").pipe(
        Flag.withDescription(
            "Load this dotenv file after .env and .env.local. The shell still wins.",
        ),
        Flag.filter(
            (value) => value.trim().length > 0,
            () => "--env-file needs a path.",
        ),
        Flag.optional,
    );
};
