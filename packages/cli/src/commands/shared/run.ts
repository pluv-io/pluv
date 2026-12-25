import { Effect, Option } from "effect";
import { CliError } from "effect/cli";
import { loadDotenv } from "../../config/loadDotenv";
import { pluvRoot } from "../pluv/root";

export const run = (action: (envFile: string | undefined) => Promise<void>) => {
    return Effect.gen(function* () {
        const { envFile } = yield* pluvRoot;
        const path = Option.getOrUndefined(envFile);

        return yield* Effect.tryPromise({
            try: () => {
                loadDotenv(process.cwd(), { envFile: path });

                return action(path);
            },
            catch: (cause) => {
                return new CliError.UserError({
                    cause,
                    userMessage: cause instanceof Error ? cause.message : "pluv failed.",
                });
            },
        });
    });
};
