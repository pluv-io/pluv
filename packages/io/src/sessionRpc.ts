import type {
    BaseClientEventRecord,
    BaseIOEventRecord,
    InferIOAuthorize,
    SessionRpcClientEvent,
    SessionRpcReplyEvent,
} from "@pluv/types";
import type { IODefs, SetKey } from "./IODefs";
import type { IORoom } from "./IORoom";
import { PluvProcedure } from "./PluvProcedure";
import type { PluvRouter } from "./PluvRouter";
import type { SessionEventContext } from "./types";

type AuthorizeFor<T extends IODefs> = InferIOAuthorize<IORoom<T>>;

export type SessionRpcRecord<T extends IODefs, TEvent extends SessionRpcClientEvent> = Pick<
    BaseIOEventRecord<AuthorizeFor<T>>,
    SessionRpcReplyEvent<TEvent>
>;

export type SessionRpcExecute<T extends IODefs, TEvent extends SessionRpcClientEvent> = (
    data: BaseClientEventRecord[TEvent],
    context: SessionEventContext<T>,
) => Promise<SessionRpcRecord<T, TEvent>>;

export type SessionRouter<T extends IODefs> = PluvRouter<SetKey<T, "events", {}>>;

export type SessionProtocolHost<T extends IODefs = IODefs> = Pick<
    SessionRpcHostExecute<T>,
    "invokePresenceProcedure" | "invokeStorageProcedure"
>;

type SessionRpcHostExecute<T extends IODefs> = {
    invokePresenceProcedure: SessionRpcExecute<T, "$invokePresenceProcedure">;
    invokeStorageProcedure: SessionRpcExecute<T, "$invokeStorageProcedure">;
};

export const unconfiguredSessionProtocolHost = <T extends IODefs>(): SessionProtocolHost<T> => {
    const fail = () =>
        Promise.reject(new Error("Session protocol host is not configured for treaty invoke"));

    return {
        invokePresenceProcedure: fail,
        invokeStorageProcedure: fail,
    };
};

export const createSessionRpcFactory = <T extends IODefs>() => {
    return <TEvent extends SessionRpcClientEvent>(
        reply: SessionRpcReplyEvent<TEvent>,
        execute: SessionRpcExecute<T, TEvent>,
    ): PluvProcedure<T, BaseClientEventRecord[TEvent], {}> => {
        return new PluvProcedure<T, BaseClientEventRecord[TEvent], {}>({
            self: () => ({}),
            rpc: { reply, execute },
        });
    };
};
