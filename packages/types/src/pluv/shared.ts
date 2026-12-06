import type { StandardSchemaV1 } from "@standard-schema/spec";
import type { Id, IsAny, Json, JsonObject, MaybePromise, UnionToIntersection } from "../general";
import type { CrdtDocFactory } from "./crdt";
import type { OperatorUser, ParticipantKind } from "./operator";

export type BaseUser = {
    id: string;
};

export type ParticipantRef = {
    kind: ParticipantKind;
    operator: OperatorUser | null;
};

export type ParticipantRecord<TUser extends BaseUser> = ParticipantRef & {
    data: Id<TUser>;
};

export type PresenceSeq = {
    presence: number | null;
};

export interface SessionPresence<
    TPresence extends JsonObject | null = JsonObject | null,
> extends ParticipantRef {
    presence: TPresence;
    seq: PresenceSeq;
}

export type KindStats = {
    connectionCount: number;
    userCount: number;
};

export type RoomStatsByKind = {
    [Kind in ParticipantKind]: KindStats;
};

export type ListUsersCursor = {
    kind: ParticipantKind;
    id: string;
};

export type RoomError = {
    message: string;
    stack?: string | null;
};

export interface BaseClientEventRecord {
    $getOthers: {};
    $initializeSession: {
        presence: JsonObject | null;
        stateVector?: string | null;
        update: string | null;
    };
    $invokePresenceProcedure: {
        name: string;
        data: Json;
        requestId: string;
    };
    $invokeStorageProcedure: {
        name: string;
        data: Json;
        requestId: string;
    };
    $listUsers: {
        cursor?: ListUsersCursor | null;
        kinds?: readonly ParticipantKind[];
        limit?: number;
        requestId: string;
    };
    $ping: {};
    $updatePresence: {
        presence: JsonObject | null;
        procedure?: string | null;
    };
    $syncStorage: {
        /**
         * @description This client's `getStateVector()`. An empty string asks for the whole
         * document.
         */
        stateVector: string;
    };
    $updateStorage: {
        origin: string | null;
        /**
         * @description This update is the reply to `$storageResync`. The server does not ask
         * again when the reply leaves the document unchanged.
         */
        resync?: boolean | null;
        update: string | null;
        procedure?: string | null;
    };
}

export type BaseClientMessage = InferEventMessage<BaseClientEventRecord>;

export interface BaseSessionRpcRecord {
    $invokePresenceProcedure: { reply: "$presenceProcedureResult" };
    $invokeStorageProcedure: { reply: "$storageProcedureResult" };
    $listUsers: { reply: "$usersPage" };
}

export type SessionRpcClientEvent = keyof BaseSessionRpcRecord;

export type SessionRpcReplyEvent<TEvent extends SessionRpcClientEvent> =
    BaseSessionRpcRecord[TEvent]["reply"];

export type SessionRpcInput<TEvent extends SessionRpcClientEvent> = BaseClientEventRecord[TEvent];

export type SessionRpcResult<
    TAuthorize extends IOAuthorize<any>,
    TEvent extends SessionRpcClientEvent,
> = BaseIOEventRecord<TAuthorize>[SessionRpcReplyEvent<TEvent>];

export type RpcProcedureConfig<TInput extends Record<string, any> = Record<string, any>> = {
    reply: string;
    execute: (data: TInput, ...args: any[]) => MaybePromise<Record<string, JsonObject>>;
};

export type BaseIOEventRecord<TAuthorize extends IOAuthorize<any>> = {
    $error: RoomError;
    $exit: {
        sessionId: string;
        user: Id<InferIOAuthorizeUser<TAuthorize>>;
        operator: OperatorUser | null;
    };
    $othersReceived: {
        myConnectionIds: string[];
        others: {
            connectionIds: string[];
            data: Id<InferIOAuthorizeUser<TAuthorize>>;
            session: SessionPresence<JsonObject | null>;
        }[];
    };
    $pong: {};
    $presenceProcedureResult:
        | {
              requestId: string;
              success: true;
              presence: JsonObject | null;
              seq: PresenceSeq;
          }
        | {
              requestId: string;
              success: false;
              error: RoomError;
          };
    $roomStats: RoomStatsByKind;
    $presenceUpdated: {
        user: Id<InferIOAuthorizeUser<TAuthorize>>;
        session: SessionPresence<JsonObject>;
    };
    $registered: {
        sessionId: string;
        state: string | null;
        stats: RoomStatsByKind;
        session: SessionPresence<JsonObject | null>;
    };
    $storageProcedureResult:
        | {
              requestId: string;
              success: true;
          }
        | {
              requestId: string;
              success: false;
              error: RoomError;
          };
    $storageReceived: {
        changeKind: "empty" | "initialized" | "unchanged";
        state: string;
    };
    $storageDiff: {
        update: string;
    };
    $storageResync: {
        /**
         * @description The server's `getStateVector()`. The caller who sent the update replies
         * with `encodeDiff` of this, because the server could not integrate that update.
         */
        stateVector: string;
    };
    $storageUpdated: {
        /**
         * @description Bytes to merge into the local document. The changes the server integrated.
         */
        state: string;
    };
    $syncStateReceived: {
        connectionIds: readonly string[];
    };
    $userJoined: {
        connectionId: string;
        user: Id<InferIOAuthorizeUser<TAuthorize>>;
        session: SessionPresence<JsonObject>;
    };
    $usersPage:
        | {
              requestId: string;
              success: true;
              pageInfo: {
                  endCursor: ListUsersCursor | null;
                  hasNextPage: boolean;
                  totalCount: number;
              };
              users: ParticipantRecord<InferIOAuthorizeUser<TAuthorize>>[];
          }
        | {
              requestId: string;
              success: false;
              error: {
                  code: "FAILED" | "INVALID_LIMIT";
                  message: string;
              };
          };
};

export interface EventMessage<TEvent extends string, TData extends JsonObject = {}> {
    data: TData;
    type: TEvent;
}

export type EventRecord<TEvent extends string, TData extends JsonObject> = {
    [key in `${TEvent}`]: TData;
};

export type GetEventMessage<
    T extends EventRecord<string, any>,
    TEvent extends keyof T,
> = TEvent extends string ? EventMessage<TEvent, T[TEvent]> : never;

export type InferStandardSchemaOutput<TSchema> =
    TSchema extends StandardSchemaV1<any, infer TOutput> ? TOutput : never;

export type TreatyProcedureKind = "presence" | "storage";

export type TreatyProcedureLike<
    TKind extends TreatyProcedureKind = TreatyProcedureKind,
    TInput extends Record<string, any> = Record<string, any>,
> = {
    kind: TKind;
    readonly prepared?: boolean;
    config: {
        description?: string | null;
        input?: StandardSchemaV1<unknown, TInput> | null;
        prepare?: ((data: never, ...args: any[]) => unknown) | null;
        resolve?: ((data: never, ...args: any[]) => unknown) | null;
        transact?: boolean | null;
    };
    apply: (data: unknown, context: any, prepared?: unknown) => unknown;
    load?: (data: unknown, context: any) => Promise<{ input: unknown; prepared: unknown }>;
};

export type InferTreatyProcedureInput<TProcedure extends TreatyProcedureLike<any, any>> =
    TProcedure extends TreatyProcedureLike<any, infer TInput> ? Id<TInput> : never;

export type InferTreatyPresenceProcedures<TTreaty extends TreatyLike | undefined> =
    TTreaty extends TreatyLike ? TTreaty["_defs"]["procedures"]["presence"] : {};

export type InferTreatyStorageProcedures<TTreaty extends TreatyLike | undefined> =
    TTreaty extends TreatyLike ? TTreaty["_defs"]["procedures"]["storage"] : {};

export type TreatyProcedureInputJson = {
    description: string | null;
    input: unknown;
};

export type TreatyProcedureInputsJson<TProcedures extends Record<string, TreatyProcedureLike>> = {
    [K in keyof TProcedures]: TreatyProcedureInputJson;
};

export type TreatyProceduresJson<
    TPresence extends Record<string, TreatyProcedureLike> = Record<
        string,
        TreatyProcedureLike<"presence">
    >,
    TStorage extends Record<string, TreatyProcedureLike> = Record<
        string,
        TreatyProcedureLike<"storage">
    >,
> = {
    presence: TreatyProcedureInputsJson<TPresence>;
    storage: TreatyProcedureInputsJson<TStorage>;
};

export interface TreatyLike {
    user: StandardSchemaV1<unknown, BaseUser>;
    presence?: StandardSchemaV1<any, any> | undefined;
    storage?: CrdtDocFactory<any, any, any, any> | undefined;
    toUserOutputJsonSchema(): unknown;
    toPresenceOutputJsonSchema(): unknown;
    toStorageSchemaAst(): unknown;
    toProcedureSchemas(): TreatyProceduresJson<
        this["_defs"]["procedures"]["presence"],
        this["_defs"]["procedures"]["storage"]
    >;
    _defs: {
        user: StandardSchemaV1<unknown, BaseUser>;
        presence: StandardSchemaV1<any, any> | undefined;
        storage: CrdtDocFactory<any, any, any, any> | undefined;
        procedures: {
            presence: Record<string, TreatyProcedureLike<"presence">>;
            storage: Record<string, TreatyProcedureLike<"storage">>;
        };
    };
}

export type InferTreatyUser<TTreaty extends TreatyLike | undefined> = TTreaty extends TreatyLike
    ? InferIOAuthorizeUser<{ user: TTreaty["user"] }>
    : BaseUser;

export type InferTreatyPresence<TTreaty extends TreatyLike | undefined> = TTreaty extends TreatyLike
    ? InferStandardSchemaOutput<TTreaty["presence"]>
    : never;

export type InferTreatyStorage<TTreaty extends TreatyLike | undefined> = TTreaty extends TreatyLike
    ? TTreaty["storage"]
    : undefined;

export type InferIOAuthorize<TIO extends IOLike> =
    TIO extends IOLike<infer D>
        ? IsAny<D> extends true
            ? { user: StandardSchemaV1<unknown, any> }
            : { user: D["treaty"]["user"] }
        : never;

export type InferIOAuthorizeUser<TAuthorize> =
    IsAny<TAuthorize> extends true
        ? any
        : TAuthorize extends { user: infer TUserSchema }
          ? InferStandardSchemaOutput<TUserSchema> extends infer TUser extends BaseUser
              ? TUser
              : BaseUser
          : never;

export type IOAuthorize<TUser extends BaseUser = any> = {
    secret?: string;
    user: StandardSchemaV1<unknown, TUser>;
};

export type IOAuthorizeEventMessage<TIO extends IOLike> = {
    connectionId: string;
    user: InferIOAuthorizeUser<InferIOAuthorize<TIO>>;
    operator: OperatorUser | null;
};

export type ProcedureLike<
    TInput extends Record<string, any> = {},
    TOutput extends EventRecord<string, any> = {},
> = {
    config: {
        broadcast?:
            | ((data: TInput, ...args: any[]) => MaybePromise<Partial<TOutput> | void>)
            | null;
        input?: StandardSchemaV1<unknown, TInput> | null;
        self?: ((data: TInput, ...args: any[]) => MaybePromise<Partial<TOutput> | void>) | null;
        rpc?: RpcProcedureConfig<TInput> | null;
    };
};

export interface IORouterLike<TEvents extends Record<string, ProcedureLike<any, any>> = {}> {
    _defs: {
        events: TEvents;
    };
}

export type IOLikeDefs = {
    treaty: TreatyLike;
    events: Record<string, ProcedureLike<any, any>>;
};

export interface IOLike<T extends IOLikeDefs = any> extends IORouterLike<T["events"]> {
    _defs: T;
}

export type InferIOCrdtKind<TIO extends IOLike> = InferIOStorage<TIO>;

export type InferIOCrdt<TIO extends IOLike> = InferIOStorage<TIO>;

export type InferIOStorage<TIO extends IOLike> =
    TIO extends IOLike<infer D> ? (IsAny<D> extends true ? any : D["treaty"]["storage"]) : never;

export type InferIOTreaty<TIO extends IOLike> =
    TIO extends IOLike<infer D> ? (IsAny<D> extends true ? TreatyLike : D["treaty"]) : TreatyLike;

export type InferIOEvents<TIO extends IOLike> =
    TIO extends IOLike<infer D>
        ? IsAny<D> extends true
            ? any
            : {
                  [P in keyof D["events"]]: ProcedureLike<
                      InferIOProcedureInput<D["events"][P]>,
                      InferIOProcedureOutput<D["events"][P]>
                  >;
              }
        : never;

export type InferIOProcedureInput<TProcedure extends ProcedureLike<any, any>> =
    TProcedure extends ProcedureLike<infer IInput, any> ? Id<IInput> : never;

export type InferIOProcedureOutput<TProcedure extends ProcedureLike<any, any>> =
    TProcedure extends ProcedureLike<any, infer IOutput> ? Id<IOutput> : never;

export type InferEventsInput<TEvents extends Record<string, ProcedureLike<any, any>>> = {
    [P in keyof TEvents]: TEvents[P] extends ProcedureLike<infer IInput, any> ? Id<IInput> : never;
};

export type InferEventsOutput<TEvents extends Record<string, ProcedureLike<any, any>>> =
    UnionToIntersection<
        {
            [P in keyof TEvents]: TEvents[P] extends ProcedureLike<any, infer IOutput>
                ? Id<IOutput>
                : never;
        }[keyof TEvents]
    >;

export type InferIOInput<TRouter extends IORouterLike<any>> =
    TRouter extends IORouterLike<infer IEvents> ? InferEventsInput<IEvents> : never;

export type InferIOOutput<TRouter extends IORouterLike<any>> =
    TRouter extends IORouterLike<infer IEvents> ? InferEventsOutput<IEvents> : never;

export type InferEventMessage<
    TEvents = EventRecord<string, any>,
    TEvent extends keyof TEvents = keyof TEvents,
> =
    TEvents extends EventRecord<string, any>
        ? { [P in TEvent]: P extends string ? Id<EventMessage<P, TEvents[P]>> : never }[TEvent]
        : never;

export type ServerOriginEvent = "$error" | "$roomStats" | "$syncStateReceived";

export type IOEventMessage<
    TIO extends IOLike,
    TEvent extends keyof InferIOOutput<TIO> = keyof InferIOOutput<TIO>,
> = Id<
    { room: string } & InferEventMessage<InferIOOutput<TIO>, TEvent> &
        (InferEventMessage<InferIOOutput<TIO>, TEvent>["type"] extends ServerOriginEvent
            ? {
                  connectionId?: string | null;
                  user?: InferIOAuthorizeUser<InferIOAuthorize<TIO>> | null;
                  operator?: OperatorUser | null;
              }
            : IOAuthorizeEventMessage<TIO>)
>;
