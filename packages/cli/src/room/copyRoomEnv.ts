/** Replace `process.env` with the string bindings from the room. */
export const copyRoomEnv = (env: Record<string, unknown>): void => {
    const host = globalThis as {
        process?: { env?: Record<string, string | undefined> };
    };
    const runtime = (host.process ??= { env: {} });
    const processEnv = (runtime.env ??= {});

    for (const key of Object.keys(processEnv)) delete processEnv[key];

    for (const [key, value] of Object.entries(env)) {
        if (typeof value === "string") processEnv[key] = value;
    }
};
