import type { Subject } from "wonka";
import type { Id, JsonObject } from "../general";
import type { CrdtDocLike } from "./crdt";
import type { ConnectionState, StorageState } from "./enums";
import type {
    OperatorUser,
    ParticipantKind,
    ParticipantKindOptions,
    ParticipantKindsOptions,
} from "./operator";
import type {
    InferIOAuthorize,
    InferIOAuthorizeUser,
    InferIOInput,
    InferIOOutput,
    InferTreatyProcedureInput,
    IOEventMessage,
    IOLike,
    KindStats,
    ListUsersCursor,
    ParticipantRecord,
    RoomError,
    TreatyLike,
    TreatyProcedureLike,
} from "./shared";

export interface AuthorizationState<TIO extends IOLike> {
    token: string | null;
    user: Id<InferIOAuthorizeUser<InferIOAuthorize<TIO>>> | null;
    kind: ParticipantKind;
    operator: OperatorUser | null;
}

export type OtherSubscriptionCallback<TIO extends IOLike, TPresence extends Record<string, any>> = (
    value: Id<UserInfo<TIO, TPresence>> | null,
) => void;

export type OtherSubscriptionFn<TIO extends IOLike, TPresence extends Record<string, any>> = (
    userId: string,
    callback: OtherSubscriptionCallback<TIO, TPresence>,
    options?: ParticipantKindOptions,
) => () => void;

export type OthersSubscriptionEvent<TIO extends IOLike, TPresence extends Record<string, any>> =
    | { kind: "clear" }
    | { kind: "enter"; user: Id<UserInfo<TIO, TPresence>> }
    | { kind: "leave"; user: Id<UserInfo<TIO, TPresence>> }
    | { kind: "sync"; users: readonly Id<UserInfo<TIO, TPresence>>[] }
    | { kind: "update"; user: Id<UserInfo<TIO, TPresence>> };

export type OthersSubscriptionCallback<
    TIO extends IOLike,
    TPresence extends Record<string, any>,
> = (
    value: readonly Id<UserInfo<TIO, TPresence>>[],
    event: OthersSubscriptionEvent<TIO, TPresence>,
) => void;

export type OthersSubscriptionFn<TIO extends IOLike, TPresence extends Record<string, any>> = (
    callback: OthersSubscriptionCallback<TIO, TPresence>,
    options?: ParticipantKindsOptions,
) => () => void;

export interface StateNotifierSubjects<TIO extends IOLike, TPresence extends Record<string, any>> {
    connection: Subject<Id<WebSocketState<TIO>>>;
    "my-presence": Subject<TPresence | null>;
    myself: Subject<Readonly<Id<UserInfo<TIO, TPresence>>> | null>;
    others: Subject<readonly Id<UserInfo<TIO, TPresence>>[]>;
    roomStats: Subject<RoomStats>;
    "storage-loaded": Subject<boolean>;
}

type InferSubjectValue<
    TIO extends IOLike,
    TPresence extends Record<string, any>,
    TSubject extends keyof StateNotifierSubjects<TIO, TPresence>,
> =
    StateNotifierSubjects<TIO, TPresence>[TSubject] extends Subject<infer IValue>
        ? Id<IValue>
        : never;

export type SubscriptionCallback<
    TIO extends IOLike,
    TPresence extends Record<string, any>,
    TSubject extends keyof StateNotifierSubjects<TIO, TPresence>,
> = (value: InferSubjectValue<TIO, TPresence, TSubject>) => void;

export type UpdateMyPresenceAction<TPresence extends Record<string, any>> =
    | Partial<TPresence>
    | ((oldPresence: TPresence | null) => Partial<TPresence>);

export interface UserRecord<TIO extends IOLike> {
    data: Id<InferIOAuthorizeUser<InferIOAuthorize<TIO>>>;
}

export interface UserInfo<
    TIO extends IOLike,
    TPresence extends Record<string, any> = {},
> extends UserRecord<TIO> {
    presence: TPresence;
    kind: ParticipantKind;
    operator: OperatorUser | null;
}

export type RoomStats = KindStats;

export type RoomErrorSubscriptionCallback = (error: RoomError) => void;

export type RoomErrorSubscriptionFn = (callback: RoomErrorSubscriptionCallback) => () => void;

export type ListUsersOptions = {
    cursor?: ListUsersCursor | null;
    kinds?: readonly ParticipantKind[];
    limit?: number;
};

export type ListUsersRow<TIO extends IOLike> = ParticipantRecord<
    InferIOAuthorizeUser<InferIOAuthorize<TIO>>
>;

export type UsersPage<TIO extends IOLike> = {
    pageInfo: {
        endCursor: ListUsersCursor | null;
        hasNextPage: boolean;
        totalCount: number;
    };
    users: ListUsersRow<TIO>[];
};

export type ListUsersErrorCode = "FAILED" | "INVALID_LIMIT" | "NOT_CONNECTED";

export type ListUsersError = {
    code: ListUsersErrorCode;
    message: string;
};

export type ListUsersResult<TIO extends IOLike> =
    | {
          success: true;
          pageInfo: UsersPage<TIO>["pageInfo"];
          users: UsersPage<TIO>["users"];
      }
    | {
          success: false;
          error: ListUsersError;
      };

export interface WebSocketConnection {
    /**
     * @description How many times a connection attempt was made. This will increment upon each
     * unsuccessful attempt, and will reset upon a successful connection.
     * @date April 13, 2025
     */
    attempts: number;
    id: string | null;
    state: ConnectionState;
}

export interface StorageInfo {
    state: StorageState;
}

export interface WebSocketState<TIO extends IOLike> {
    authorization: AuthorizationState<TIO>;
    connection: WebSocketConnection;
    storage: StorageInfo;
    webSocket: WebSocket | null;
}

export type BroadcastProxy<TIO extends IOLike> = (<TEvent extends keyof InferIOInput<TIO>>(
    event: TEvent,
    data: Id<InferIOInput<TIO>[TEvent]>,
) => Promise<void>) & {
    [PEvent in keyof InferIOInput<TIO>]: (data: Id<InferIOInput<TIO>[PEvent]>) => Promise<void>;
};

export type PresenceProcedureProxy<
    TProcedures extends Record<string, TreatyProcedureLike<"presence">> = {},
> = (<TName extends Extract<keyof TProcedures, string>>(
    name: TName,
    data: InferTreatyProcedureInput<TProcedures[TName]>,
) => Promise<void>) & {
    [TName in Extract<keyof TProcedures, string>]: (
        data: InferTreatyProcedureInput<TProcedures[TName]>,
    ) => Promise<void>;
};

export type StorageProcedureProxy<
    TProcedures extends Record<string, TreatyProcedureLike<"storage">> = {},
> = (<TName extends Extract<keyof TProcedures, string>>(
    name: TName,
    data: InferTreatyProcedureInput<TProcedures[TName]>,
) => void) & {
    [TName in Extract<keyof TProcedures, string>]: (
        data: InferTreatyProcedureInput<TProcedures[TName]>,
    ) => void;
};

export type ServerPresenceProcedureProxy<
    TProcedures extends Record<string, TreatyProcedureLike<"presence">> = {},
    TPresence = JsonObject | null,
> = (<TName extends Extract<keyof TProcedures, string>>(
    name: TName,
    data: InferTreatyProcedureInput<TProcedures[TName]>,
) => Promise<TPresence>) & {
    [TName in Extract<keyof TProcedures, string>]: (
        data: InferTreatyProcedureInput<TProcedures[TName]>,
    ) => Promise<TPresence>;
};

export type ServerStorageProcedureProxy<
    TProcedures extends Record<string, TreatyProcedureLike<"storage">> = {},
> = (<TName extends Extract<keyof TProcedures, string>>(
    name: TName,
    data: InferTreatyProcedureInput<TProcedures[TName]>,
) => Promise<void>) & {
    [TName in Extract<keyof TProcedures, string>]: (
        data: InferTreatyProcedureInput<TProcedures[TName]>,
    ) => Promise<void>;
};

export type ServerRoomProxy<
    TTreaty extends TreatyLike = TreatyLike,
    TPresence = JsonObject | null,
> = {
    presence: ServerPresenceProcedureProxy<TTreaty["_defs"]["procedures"]["presence"], TPresence>;
    storage: ServerStorageProcedureProxy<TTreaty["_defs"]["procedures"]["storage"]>;
};

export type PublicEventKey<TEvents> = Exclude<Extract<keyof TEvents, string>, `$${string}`>;

export type EventNotifierSubscriptionCallback<
    TIO extends IOLike,
    TEvent extends keyof InferIOOutput<TIO>,
> = (value: Id<IOEventMessage<TIO, TEvent>>) => void;

export type EventSubscriptionFn<TIO extends IOLike> = <
    TEvent extends PublicEventKey<InferIOOutput<TIO>>,
>(
    event: TEvent,
    callback: EventNotifierSubscriptionCallback<TIO, TEvent>,
) => () => void;

export type EventProxy<TIO extends IOLike> = EventSubscriptionFn<TIO> & {
    [PEvent in PublicEventKey<InferIOOutput<TIO>>]: (
        callback: EventNotifierSubscriptionCallback<TIO, PEvent>,
    ) => () => void;
};

export type StorageSubscriptionCallback<
    TJson extends Record<string, any>,
    TKey extends keyof TJson,
> = (value: TJson[TKey]) => void;

export type StorageSubscriptionFn<TJson extends Record<string, any>> = <TKey extends keyof TJson>(
    key: TKey,
    fn: StorageSubscriptionCallback<TJson, TKey>,
) => () => void;

export type StorageRootSubscriptionCallback<TJson extends Record<string, any>> = (
    value: TJson,
) => void;

export type StorageRootSubscriptionFn<TJson extends Record<string, any>> = (
    callback: StorageRootSubscriptionCallback<TJson>,
) => () => void;

export type StorageProxy<TJson extends Record<string, any>> = StorageSubscriptionFn<TJson> &
    StorageRootSubscriptionFn<TJson> & {
        [PKey in keyof TJson]: (callback: StorageSubscriptionCallback<TJson, PKey>) => () => void;
    };

export type SubscribeFn<TValue extends unknown> = (callback: (value: TValue) => void) => () => void;

export type SubscribeProxy<
    TIO extends IOLike,
    TPresence extends Record<string, any>,
    TJson extends Record<string, any>,
> = (<TSubject extends keyof StateNotifierSubjects<TIO, TPresence>>(
    name: TSubject,
    callback: SubscriptionCallback<TIO, TPresence, TSubject>,
) => () => void) & {
    connection: SubscribeFn<Id<WebSocketState<TIO>>>;
    error: RoomErrorSubscriptionFn;
    event: EventProxy<TIO>;
    myPresence: SubscribeFn<TPresence | null>;
    myself: SubscribeFn<Id<UserInfo<TIO>> | null>;
    other: OtherSubscriptionFn<TIO, TPresence>;
    others: OthersSubscriptionFn<TIO, TPresence>;
    roomStats: SubscribeFn<RoomStats>;
    storage: StorageProxy<TJson>;
    storageLoaded: SubscribeFn<boolean>;
};

export interface RoomEventListenerMap {
    close: (event: CloseEvent | null) => void;
    error: (event: Event) => void;
    message: (event: MessageEvent<any>) => void;
    open: (event: Event) => void;
}

export interface RoomLike<
    TIO extends IOLike,
    TDoc extends any,
    TPresence extends Record<string, any> = {},
    TStorage extends Record<string, any> = {},
    TJson extends Record<string, any> = any,
    TTreaty extends TreatyLike = TreatyLike,
> {
    id: string;
    broadcast: BroadcastProxy<TIO>;
    presence: PresenceProcedureProxy<TTreaty["_defs"]["procedures"]["presence"]>;
    server: ServerRoomProxy<TTreaty, TPresence | null>;
    storage: StorageProcedureProxy<TTreaty["_defs"]["procedures"]["storage"]>;

    addEventListener<TKind extends keyof RoomEventListenerMap>(
        kind: TKind,
        handler: RoomEventListenerMap[TKind],
    ): () => void;

    canRedo(): boolean;

    canUndo(): boolean;

    getDoc(): CrdtDocLike<TDoc, TStorage, TJson>;

    getConnection(): WebSocketConnection;

    getMyPresence(): TPresence;

    getMyself(): Id<UserInfo<TIO, TPresence>> | null;

    getOther(userId: string, options?: ParticipantKindOptions): Id<UserInfo<TIO, TPresence>> | null;

    getOtherByConnectionId(
        connectionId: string,
        options?: ParticipantKindsOptions,
    ): Id<UserInfo<TIO, TPresence>> | null;

    getOthers(options?: ParticipantKindsOptions): readonly Id<UserInfo<TIO, TPresence>>[];

    getRoomStats(options?: ParticipantKindsOptions): RoomStats;

    getStorage<TKey extends keyof TStorage>(type: TKey): TStorage[TKey] | null;

    getStorageJson(): TJson | null;
    getStorageJson<TKey extends keyof TJson>(type: TKey): TJson[TKey] | null;

    getStorageLoaded: () => boolean;

    listUsers(options?: ListUsersOptions): Promise<ListUsersResult<TIO>>;

    redo(): void;

    subscribe: SubscribeProxy<TIO, TPresence, TJson>;

    transact(fn: (storage: TStorage) => void, origin?: string): void;

    undo(): void;

    updateMyPresence(presence: UpdateMyPresenceAction<TPresence>): void;
}
