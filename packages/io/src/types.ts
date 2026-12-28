import type { AbstractCrdtDocFactory, InferDocLike } from "@pluv/crdt";
import type {
    BaseUser,
    CrdtDocLike,
    EventRecord,
    Id,
    InferEventMessage,
    InferEventsOutput,
    InferTreatyUser,
    JsonObject,
    Maybe,
    MaybePromise,
    OperatorUser,
    ParticipantKind,
    PresenceSeq,
    SessionPresence,
    StandardSchemaV1,
} from "@pluv/types";
import type {
    AbstractPlatform,
    InferContextArgsType,
    InferInitContextType,
    InferPlatformWebSocketSource,
    InferPlatformWebSocketType,
} from "./AbstractPlatform";
import type { AbstractWebSocket } from "./AbstractWebSocket";
import type { AbstractPersistence } from "./AbstractPersistence";
import type { IODefs } from "./IODefs";
import type { PluvRouter } from "./PluvRouter";
import type { DeferredResult } from "./roomEffects";

export type { DeferredResult };

export type PluvContext<
    TPlatform extends AbstractPlatform<any, any, any, any>,
    TContext extends Record<string, any>,
> =
    | MaybePromise<TContext>
    | ([InferContextArgsType<TPlatform>] extends [void]
          ? () => MaybePromise<TContext>
          : (params: InferContextArgsType<TPlatform>) => MaybePromise<TContext>);

export type EventResolverKind = "broadcast" | "self";

export type EventResolver<
    _TKind extends EventResolverKind = EventResolverKind,
    T extends IODefs = IODefs,
    TInput extends JsonObject = {},
    TOutput extends EventRecord<string, any> = {},
> = (data: TInput, context: EventResolverContext<T>) => MaybePromise<TOutput | void>;

export type EventResolverPresence<T extends IODefs = IODefs> =
    T["treaty"]["presence"] extends StandardSchemaV1<any, infer TPresence>
        ? TPresence | null
        : JsonObject | null;

export type EventResolverDoc<T extends IODefs = IODefs> =
    T["treaty"]["storage"] extends AbstractCrdtDocFactory<any, any, any, any>
        ? InferDocLike<T["treaty"]["storage"]>
        : CrdtDocLike<any, any>;

/**
 * Context passed to user procedures. Session and storage protocol procedures
 * use a wider internal context.
 */
export interface EventResolverContext<T extends IODefs = IODefs> {
    connectionId: string;
    context: T["context"];
    doc: EventResolverDoc<T>;
    kind: ParticipantKind;
    operator: OperatorUser | null;
    presence: EventResolverPresence<T>;
    room: string;
    time: number;
    user: InferTreatyUser<T["treaty"]>;
}

/** @internal Storage `$` procedures see the document, persistence, and the seeded flag. */
export interface StorageEventContext<T extends IODefs = IODefs> {
    doc: EventResolverDoc<T>;
    persistence: AbstractPersistence;
    storageSeeded: boolean;
}

/** @internal Session `$` procedures see the connection list and attachment sink. */
export interface SessionEventContext<T extends IODefs = IODefs> {
    connectionId: string;
    kind: ParticipantKind;
    operator: OperatorUser | null;
    platform: T["platform"];
    presence: EventResolverPresence<T>;
    room: string;
    session: WebSocketSession<T>;
    sessions: readonly WebSocketSession<T>[];
    time: number;
    user: InferTreatyUser<T["treaty"]>;
}

export type SendMessageOptions =
    | { type?: "broadcast"; sessionIds?: readonly string[] }
    | { type: "self" };

export interface WebSocketSessionTimers {
    ping: number;
}

export type WebSocketSessionSeq = PresenceSeq;

export interface WebSocketSerializedState extends SessionPresence<JsonObject | null> {
    quit: boolean;
    room: string;
    timers: WebSocketSessionTimers;
}

export type WebSocketSession<T extends IODefs = IODefs> = WebSocketSerializedState & {
    id: string;
    kind: ParticipantKind;
    operator: OperatorUser | null;
    user: InferTreatyUser<T["treaty"]>;
    webSocket: AbstractWebSocket;
};

export type MergeEventRecords<
    TEventRecords extends EventRecord<string, any>[],
    TRoot extends EventRecord<string, any> = {},
> = TEventRecords extends [
    infer IHead extends EventRecord<string, any>,
    ...infer ITail extends EventRecord<string, any>[],
]
    ? MergeEventRecords<
          ITail,
          Omit<TRoot, keyof IHead> & {
              [P in keyof IHead]: TRoot extends Record<P, any> ? TRoot[P] | IHead[P] : IHead[P];
          }
      >
    : Id<TRoot>;

export type GetInitialStorageEvent<TContext extends Record<string, any>> = {
    context: TContext;
    room: string;
};

export type GetInitialStorageFn<TContext extends Record<string, any>> = (
    event: GetInitialStorageEvent<TContext>,
) => MaybePromise<Maybe<string>>;

export type ResolvedPluvIOAuthorize<TUser extends BaseUser = any> = {
    user: StandardSchemaV1<unknown, TUser>;
    secret: string;
};

export type PluvIOSecret<
    TPlatform extends AbstractPlatform<any, any, any, any> = AbstractPlatform<any, any, any, any>,
> = string | ((context: InferInitContextType<TPlatform>) => string);

export interface PluvIOLimits {
    /**
     * @description Allow a maxConnections value that would otherwise be rejected.
     */
    dangerouslyAllowHighPresenceFanout?: boolean | null;
    /**
     * @description Maximum live sockets in a room. Extra registers are rejected.
     * Must be a positive integer.
     * @default 256
     */
    maxConnections?: number | null;
    /**
     * @description Maximum size of presence object in bytes
     */
    presenceMaxSize?: number | null;
    /**
     * @description Maximum size of storage state in bytes
     */
    storageMaxSize?: number | null;
    /**
     * @description Maximum length of user id in characters
     */
    userIdMaxLength?: number | null;
    /**
     * @description Maximum combined size, in bytes, of the objects stored for one
     * session. User sessions measure the user object. Operator sessions measure
     * that user object and the operator profile together. Email is not included.
     */
    userMaxSize?: number | null;
}

export type BasePluvIOListeners<T extends IODefs = IODefs> = {
    onRoomDestroyed: (event: IORoomDestroyedEvent<T>) => void;
    onRoomMessage: (event: IORoomMessageEvent<T>) => void;
    onStorageDestroyed: (event: IORoomListenerEvent<T>) => void;
    /**
     * Document changes, about once a second, and an opening base when a
     * non-empty document is loaded. Check `kind` before treating an entry as
     * an edit. Returning means those bytes are stored on your side. The same
     * `seq` can arrive again. Do not wait on this room from the callback.
     * Another listener may also subscribe with `server.storageEdits.subscribe`
     * before `createRoom`. Every listener receives the same records, and every
     * listener must return before the room treats the batch as stored.
     * A server-run storage edit may include a truncated `input` preview.
     * The delivery rules are in `apps/docs/content/docs/architecture/storage-edits.mdx`.
     */
    onStorageEdits: (event: IOStorageEditsEvent<T>) => MaybePromise<void>;
    onStorageSnapshot: (event: IOStorageSnapshotEvent<T>) => MaybePromise<void>;
    onUserConnected: (event: IOUserConnectedEvent<T>) => void;
    onUserDisconnected: (event: IOUserDisconnectedEvent<T>) => void;
};

export type PluvIOListeners<T extends IODefs = IODefs> = BasePluvIOListeners<T>;

export type PluvIORouter<T extends IODefs = IODefs> = {
    router?: PluvRouter<T>;
};

export type IORoomListenerEvent<T extends IODefs = IODefs> = {
    context: T["context"];
    encodedState: string | null;
    room: string;
};

export type IORoomDestroyedEvent<T extends IODefs = IODefs> = {
    context: T["context"];
    room: string;
};

export type IORoomMessageEvent<T extends IODefs = IODefs> = {
    context: T["context"];
    message: InferEventMessage<
        InferEventsOutput<T["events"]>,
        keyof InferEventsOutput<T["events"]>
    >;
    kind?: ParticipantKind;
    operator?: OperatorUser | null;
    room: string;
    user?: InferTreatyUser<T["treaty"]>;
};

/** Last `seq` assigned for a room, and whether its opening base was recorded. */
export type StorageHistoryCursor = {
    seq: number;
    baseRecorded: boolean;
};

/**
 * Live encoded document, its state vector, and the edit `seq` that document
 * covers. `seq` is that covered edit cursor. `0` means the cursor has not
 * moved. A room with no edit log still returns `0`. `null` from a storage
 * read means the room is empty or a draft still has no `seq`.
 */
export type IOStorageState = {
    encodedState: string;
    seq: number;
    stateVector: string;
};

/**
 * Truncated JSON preview of server-run procedure args. `value` is `null` when
 * this write has no preview. `isTooLarge` means nothing fit, or the source
 * args exceeded 64KB.
 */
export type IOStorageEditInput = {
    isTooLarge: boolean;
    isTruncated: boolean;
    omittedKeys: readonly string[];
    value: JsonObject | null;
};

/**
 * An admitted edit before its history `seq` is assigned. `version` is the end
 * clocks from `readUpdateVersion`.
 */
export type IOStorageEditDraft<T extends IODefs = IODefs> = {
    update: string;
    version: readonly (readonly [string, number])[];
    user: InferTreatyUser<T["treaty"]> | null;
    operator: OperatorUser | null;
    procedure: string | null;
    input: IOStorageEditInput;
};

/**
 * The encoded document loaded for the room, and the state vector of that
 * document. The same `seq` is sent again after a throw or a restart. A later
 * wake does not record another base once this one has been recorded.
 */
export type IOStorageBase = {
    kind: "base";
    seq: number;
    update: string;
    stateVector: string;
};

/**
 * `user` and `operator` come from the session. `$updateStorage` supplies
 * `procedure` from the sender. `_commitLoadedStorage` names the procedure
 * the server ran and may attach a truncated `input` preview. A write that
 * was never reserved has an empty preview. `version` is the end clocks
 * of `update`.
 */
export type IOStorageEditEntry<T extends IODefs = IODefs> = IOStorageEditDraft<T> & {
    kind: "edit";
    seq: number;
};

/** One record in `onStorageEdits`. A `base` is the loaded document. An `edit` is a later change. */
export type IOStorageEdit<T extends IODefs = IODefs> = IOStorageBase | IOStorageEditEntry<T>;

export type IOStorageEditsEvent<T extends IODefs = IODefs> = {
    changes: readonly IOStorageEdit<T>[];
    context: T["context"];
    room: string;
};

export type IOStorageSnapshotEvent<T extends IODefs = IODefs> = IORoomListenerEvent<T>;

export type IOUserConnectedEvent<T extends IODefs = IODefs> = IORoomListenerEvent<T> & {
    kind?: ParticipantKind;
    operator?: OperatorUser | null;
    user?: InferTreatyUser<T["treaty"]>;
};

export type IOUserDisconnectedEvent<T extends IODefs = IODefs> = IORoomListenerEvent<T> & {
    kind?: ParticipantKind;
    operator?: OperatorUser | null;
    user?: InferTreatyUser<T["treaty"]>;
};

export type WebSocketType<TPlatform extends AbstractPlatform<any, any, any, any>> =
    | InferPlatformWebSocketType<TPlatform>
    | InferPlatformWebSocketSource<TPlatform>;

export type SnapshotFlush = "clean" | "dirty" | "closed";

export interface RoomSessionSnapshot<T extends IODefs = IODefs> {
    id: string;
    user: InferTreatyUser<T["treaty"]>;
    presence: JsonObject | null;
    kind: ParticipantKind;
    operator: OperatorUser | null;
    seq: { presence: number | null };
    lastPing: number;
    quit: boolean;
}

export type RoomPresenceSession<T extends IODefs = IODefs> = Pick<
    RoomSessionSnapshot<T>,
    "id" | "operator" | "presence" | "user"
>;

export type RoomStorageActor<T extends IODefs = IODefs> = Pick<
    RoomSessionSnapshot<T>,
    "id" | "kind" | "operator" | "presence" | "user"
>;

/** A storage `prepare` finished off the queue. The next run writes this. */
export type LoadedStorage<T extends IODefs = IODefs> = {
    actor: RoomStorageActor<T>;
    data: unknown;
    /** `StorageSnapshot.generation` when this write started. A commit after `seal` is dropped. */
    generation: number;
    name: string;
    prepared: unknown;
};

export type RoomJoinActor<T extends IODefs = IODefs> = Pick<
    RoomSessionSnapshot<T>,
    "id" | "kind" | "operator" | "user"
>;

export interface RoomEffectFrame<T extends IODefs = IODefs> {
    type: string;
    data: unknown;
    user: InferTreatyUser<T["treaty"]> | null;
    operator: OperatorUser | null;
    connectionId: string | null;
}

export interface RoomAttachment {
    presence: JsonObject | null;
    seq: number | null;
    sessionId: string;
}

export interface RoomEffects<T extends IODefs = IODefs> {
    attachments: RoomAttachment[];
    broadcast: RoomEffectFrame<T>[];
    closes: string[];
    /** Connection that produced this run. Null when the result has no single actor. */
    connectionId: string | null;
    destroy: boolean;
    error: unknown;
    self: RoomEffectFrame<T>[];
    /**
     * The in-memory document is ahead of the last snapshot, or this effect still carries a
     * `$storageUpdated` frame. The snapshot loop delivers those frames. A hosted supervisor reads
     * this off the call result.
     */
    storageDirty: boolean;
}

export interface RoomRegisterResult<T extends IODefs = IODefs> {
    user: InferTreatyUser<T["treaty"]> | null;
    kind: ParticipantKind | null;
    operator: OperatorUser | null;
    encodedState: string | null;
    error: Error | null;
}

/** A hosted call released the queue. The supervisor applies the effects on a later call. */
export type Suspended = { readonly $suspended: true };

export type WebSocketRegisterConfig<
    TPlatform extends AbstractPlatform<any, any, any, any> = AbstractPlatform<any, any, any, any>,
> = {
    token?: string | null;
} & InferInitContextType<TPlatform>;

/** Internal methods `RoomSessionManager` uses. */
export interface IORoomInternal<T extends IODefs = IODefs> {
    applyPresencePatch(params: {
        name: string;
        data: unknown;
        session: RoomPresenceSession<T>;
    }): Promise<JsonObject | null | DeferredResult<JsonObject | null> | Suspended>;
    /**
     * The deferred value stays `LoadedStorage | RoomEffects`. A hosted delivery
     * resolves with empty effects after the frames were sent.
     */
    applyStorageProcedure(params: {
        name: string;
        data: unknown;
        actor: RoomStorageActor<T>;
        /** Reads the document before this write, after storage writes that have already started. */
        getStorageJson?: () => Promise<unknown>;
        /** Settles once storage writes that have already started are in the document. */
        waitForStorage?: () => Promise<void>;
    }): Promise<RoomEffects<T> | DeferredResult<LoadedStorage<T> | RoomEffects<T>>>;
    /** Writes a loaded storage procedure. `releasePending` attaches updates already waiting. */
    commitLoadedStorage(
        loaded: LoadedStorage<T>,
        releasePending?: boolean,
    ): Promise<RoomEffects<T>>;
    close(session: RoomSessionSnapshot<T>): Promise<RoomEffects<T>>;
    destroy(): Promise<void>;
    flushSnapshot(): Promise<{
        broadcast: RoomEffectFrame<T>[];
        status: SnapshotFlush;
    }>;
    initializeStorage(params: {
        input: { stateVector?: string | null; update?: string | null };
        actor: RoomJoinActor<T>;
    }): Promise<{
        changeKind: "unchanged" | "initialized" | "empty";
        state: string | null;
        storageDirty: boolean;
    }>;
    logDebug(...data: unknown[]): void;
    message(
        session: RoomSessionSnapshot<T>,
        event: { data: unknown; type: string },
    ): Promise<RoomEffects<T> | DeferredResult<RoomEffects<T>> | Suspended>;
    register(
        ...options: keyof InferInitContextType<T["platform"]> extends never
            ? [{ token?: string }?]
            : [WebSocketRegisterConfig<T["platform"]>]
    ): Promise<RoomRegisterResult<T>>;
    dropStorageUpdates(frames: readonly RoomEffectFrame<T>[]): Promise<void>;
    queueStorageFrames(frames: readonly RoomEffectFrame<T>[]): void;
    readStorageJson(): Promise<unknown>;
    /**
     * On-demand storage read. Flushes admitted edits, then returns the encoded
     * document, its state vector, and the edit `seq` that document covers.
     * `null` means empty or withheld. `seq` is the covered edit cursor. `0`
     * means that cursor has not moved. A room with no edit log still returns
     * the encoded document, with `seq` 0. Does not write customer storage.
     */
    readStorageState(): Promise<IOStorageState | null>;
    storageDirty(): boolean | Promise<boolean>;
    userConnected(params: {
        id: string;
        encodedState: string | null;
        kind: ParticipantKind;
        operator: OperatorUser | null;
        user: InferTreatyUser<T["treaty"]>;
    }): Promise<RoomEffects<T>>;
    whenReady(): Promise<boolean>;
}

/**
 * What `manageSessions` calls. `IORoom` implements this in-process.
 * A hosted supervisor passes a stub of the same shape beside its own platform.
 */
export interface SessionRoom<T extends IODefs = IODefs> {
    readonly id: string;
    readonly limits: PluvIOLimits | null;
    readonly treaty: T["treaty"];
    readonly "~": IORoomInternal<T>;
}
