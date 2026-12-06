import type { IODefs, SetKey } from "./IODefs";
import { PluvRouter } from "./PluvRouter";
import { createSessionRouter } from "./createSessionRouter";
import { createStorageRouter } from "./createStorageRouter";
import { unconfiguredSessionProtocolHost, type SessionProtocolHost } from "./sessionRpc";
import type { IOStorageSnapshotEvent, PluvIOLimits } from "./types";

export type CreateBaseRouterParams<T extends IODefs = IODefs> = {
    host?: SessionProtocolHost<T>;
    limits: Pick<PluvIOLimits, "presenceMaxSize" | "storageMaxSize">;
    logDebug?: (...data: any[]) => void;
    onStorageSnapshot: (event: IOStorageSnapshotEvent<T>) => void;
};

type BaseRouter<T extends IODefs> = PluvRouter<SetKey<T, "events", {}>>;

/**
 * Built-in `$` protocol events. Kept separate from `PluvServer` so the protocol
 * can be constructed/tested without a full server instance. This merge only
 * fills `_defs`. `manageSessions` dispatches the session slice. The room
 * dispatches storage events plus the user's router.
 */
export const createBaseRouter = <T extends IODefs = IODefs>(
    params: CreateBaseRouterParams<T>,
): BaseRouter<T> => {
    return PluvRouter.merge(
        createSessionRouter({
            host: params.host ?? unconfiguredSessionProtocolHost<T>(),
            limits: params.limits,
        }),
        createStorageRouter(params),
    ) as BaseRouter<T>;
};
