import { Command } from "effect/cli";
import { envFileFlag } from "../shared/envFileFlag";

/** Root `pluv` command. Shared flags live here so subcommands can read them. */
export const pluvRoot = Command.make("pluv").pipe(
    Command.withDescription("CLI for pluv.io"),
    Command.withSharedFlags({
        envFile: envFileFlag(),
    }),
);
