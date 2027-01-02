import type { AbstractCrdtDocFactory } from "@pluv/crdt";
import { noop } from "@pluv/crdt";
import type {
    CrdtDocLike,
    InferTreatyProcedureInput,
    IOLike,
    InferEventMessage,
    InferEventsOutput,
    InferTreatyUser,
    JsonObject,
    Maybe,
    MaybePromise,
    OperatorUser,
    ParticipantKind,
    TreatyProcedureLike,
} from "@pluv/types";
import colors from "kleur";
import type { InferInitContextType, InferRoomContextType } from "./AbstractPlatform";
import type { IODefs, IOLikeFromDefs } from "./IODefs";
import type { PluvRouter } from "./PluvRouter";
import { RoomStorage } from "./RoomStorage";
import { StorageEdits } from "./StorageEdits";
import { emptyProcedureInputPreview, previewProcedureInput } from "./StorageEdits/utils";
import {
    StorageSnapshot,
    type SnapshotSaveResult,
    type StorageSnapshotSaveEvent,
} from "./StorageSnapshot";
import { STORAGE_EDITS_INTERVAL_MS } from "./constants";
import { authorize } from "./authorize";
import type {
    DeferredResult,
    EventResolverContext,
    GetInitialStorageFn,
    IORoomDestroyedEvent,
    IORoomListenerEvent,
    IORoomMessageEvent,
    IOStorageEditsEvent,
    IOStorageSnapshotEvent,
    IOStorageState,
    IOUserConnectedEvent,
    IOUserDisconnectedEvent,
    PluvContext,
    EventResolverPresence,
    PluvIOLimits,
    PluvIOSecret,
    IORoomInternal,
    LoadedStorage,
    RoomAttachment,
    RoomEffectFrame,
    RoomEffects,
    RoomJoinActor,
    RoomPresenceSession,
    RoomRegisterResult,
    RoomSessionSnapshot,
    RoomStorageActor,
    SessionEventContext,
    SessionRoom,
    StorageEventContext,
    WebSocketRegisterConfig,
    WebSocketSession,
} from "./types";
import { deferredResult, emptyRoomEffects } from "./roomEffects";
import {
    assertExhaustive,
    invokeProcedureResolvers,
    isThenable,
    parseOperatorUser,
    parsePluvSchema,
    resolveIOSecret,
} from "./utils";

/**
 * @experimental
 * @description Connection the host treaty procedure invoke runs as. Breaking changes may ship
 * without a major version bump.
 */
export type HostTreatyProcedureActor = {
    senderId: string;
};

/**
 * @experimental
 * @description Bound host invoke for treaty storage procedures (async). Client
 * `StorageProcedureProxy` methods return `void`; host invokes are async. Breaking changes may ship
 * without a major version bump.
 */
export type HostStorageProcedureProxy<
    TProcedures extends Record<string, TreatyProcedureLike<"storage">> = {},
> = (<TName extends Extract<keyof TProcedures, string>>(
    name: TName,
    data: InferTreatyProcedureInput<TProcedures[TName]>,
) => Promise<void>) & {
    [TName in Extract<keyof TProcedures, string>]: (
        data: InferTreatyProcedureInput<TProcedures[TName]>,
    ) => Promise<void>;
};

/**
 * @experimental
 * @description Bound host invoke for treaty presence procedures. Resolves to the presence stored
 * after the patch is applied. A hosted call that is still suspended resolves to `null`. Breaking
 * changes may ship without a major version bump.
 */
export type HostPresenceProcedureProxy<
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

/**
 * @experimental
 * @description Binds a live connection id and returns {@link HostPresenceProcedureProxy}.
 * Breaking changes may ship without a major version bump.
 */
export type HostPresenceInvoke<T extends IODefs> = (
    actor: HostTreatyProcedureActor,
) => HostPresenceProcedureProxy<
    T["treaty"]["_defs"]["procedures"]["presence"],
    EventResolverPresence<T>
>;

/**
 * @experimental
 * @description Binds a live connection id and returns {@link HostStorageProcedureProxy}. Breaking
 * changes may ship without a major version bump.
 */
export type HostStorageInvoke<TIO extends IORoom<any>> = (
    actor: HostTreatyProcedureActor,
) => HostStorageProcedureProxy<TIO["_defs"]["treaty"]["_defs"]["procedures"]["storage"]>;

export interface IORoomListeners<T extends IODefs = IODefs> {
    onRoomDestroyed: (event: IORoomDestroyedEvent<T>) => void;
    onStorageDestroyed: (event: IORoomListenerEvent<T>) => void;
    onMessage: (event: IORoomMessageEvent<T>) => void;
    onStorageSnapshot: (event: IOStorageSnapshotEvent<T>) => MaybePromise<void>;
    onUserConnected: (event: IOUserConnectedEvent<T>) => void;
    onUserDisconnected: (event: IOUserDisconnectedEvent<T>) => void;
}

/** Copied from `storageEdits.subscribe` when a room is created. */
export type IORoomStorageEdits<T extends IODefs = IODefs> = {
    down: boolean;
    listener: (event: IOStorageEditsEvent<T>) => MaybePromise<void>;
};

export type IORoomConfig<T extends IODefs = IODefs> = Partial<IORoomListeners<T>> & {
    context: PluvContext<T["platform"], T["context"]>;
    debug: boolean;
    getInitialStorage: GetInitialStorageFn<T["context"]>;
    limits: PluvIOLimits;
    platform: T["platform"];
    roomContext: InferRoomContextType<T["platform"]>;
    router: PluvRouter<T>;
    secret?: PluvIOSecret<T["platform"]>;
    storageEdits?: IORoomStorageEdits<T>;
    treaty: T["treaty"];
};

type AuthorizedIdentity<TUser> =
    | { kind: "operator"; operator: OperatorUser; user: TUser }
    | { kind: "user"; operator: null; user: TUser };

/** Clients ignore `$storageUpdated` when `connectionId` is missing. A listener write has no session. */
const SERVER_STORAGE_CONNECTION_ID = "$server";

const effectFrame = <T extends IODefs>(
    type: string,
    data: unknown,
    session: Pick<RoomSessionSnapshot<T>, "id" | "operator" | "user">,
): RoomEffectFrame<T> => ({
    connectionId: session.id,
    data,
    operator: session.operator,
    type,
    user: session.user,
});

const framesFromRecord = <T extends IODefs>(
    record: Record<string, unknown> | null | undefined,
    session: Pick<RoomSessionSnapshot<T>, "id" | "operator" | "user">,
): RoomEffectFrame<T>[] => {
    if (!record) return [];

    return Object.entries(record).map(([type, data]) => effectFrame<T>(type, data, session));
};

/**
 * One room on the server: document, event router, treaty, and listener hooks.
 * It decides what to send; RoomSessionManager holds the sockets and sends it.
 *
 * Also tracks `$storageUpdated` frames that still need a successful broadcast.
 * See `packages/io/ARCHITECTURE.md` for how that interacts with snapshots and hosting.
 */
export class IORoom<T extends IODefs = IODefs>
    implements IOLike<IOLikeFromDefs<T>>, SessionRoom<T>
{
    public readonly id: string;
    public readonly limits: PluvIOLimits;
    public readonly treaty: T["treaty"];
    /** Hooks the session manager and hosted facet call. Public methods are for app setup. */
    public readonly "~": IORoomInternal<T>;

    private _teardown: Promise<void> | null = null;
    private _uninitialize: Promise<() => Promise<void>> | null = null;

    private readonly _edits: StorageEdits<T> | null;

    private readonly _snapshot: StorageSnapshot;
    private readonly _context: PluvContext<T["platform"], T["context"]>;
    private readonly _debug: boolean;
    private readonly _listeners: IORoomListeners<T>;
    private readonly _platform: T["platform"];
    private readonly _roomContext: InferRoomContextType<T["platform"]>;
    private readonly _router: PluvRouter<T>;
    private readonly _secret?: PluvIOSecret<T["platform"]>;
    private readonly _storage: RoomStorage<T>;

    /**
     * @ignore
     * @readonly
     * @deprecated Internal use only. Changes to this will never be marked as breaking.
     */
    public get _defs() {
        return {
            context: this._context,
            events: this._router._defs.events,
            platform: this._platform,
            treaty: this.treaty,
        } as {
            context: T["context"];
            events: T["events"];
            platform: T["platform"];
            treaty: T["treaty"];
        };
    }

    constructor(id: string, config: IORoomConfig<T>) {
        const {
            _meta,
            context,
            debug,
            getInitialStorage,
            limits,
            onRoomDestroyed,
            onStorageDestroyed,
            onStorageSnapshot,
            onMessage,
            onUserConnected,
            onUserDisconnected,
            platform,
            roomContext,
            router,
            secret,
            storageEdits,
            treaty,
        } = config as IORoomConfig<T> & { _meta?: any };

        this.id = id;
        this.limits = limits;

        this._context = context;
        this._debug = debug;
        this._roomContext = roomContext;
        this._router = router;
        this._secret = secret;
        this.treaty = treaty;
        this._platform = platform.initialize({ ...(!!_meta ? { _meta } : {}), roomContext });
        this._storage = new RoomStorage({
            docFactory:
                (treaty.storage as AbstractCrdtDocFactory<any, any> | undefined) ?? noop.doc(),
            getContext: () => this._getContext(),
            getInitialStorage,
            platform: this._platform,
            room: this.id,
        });

        this._edits = storageEdits
            ? new StorageEdits({
                  getContext: () => this._getContext(),
                  getDoc: () => this._doc,
                  intervalMs: STORAGE_EDITS_INTERVAL_MS,
                  isSnapshotCurrent: () => !this._snapshot.dirty,
                  keepAlive: (promise) => {
                      this._platform.keepAlive(promise);
                  },
                  createSidecar: () => this._storage.getEmptyDoc({ gc: false }),
                  down: storageEdits.down,
                  maxBytes: this.limits.storageMaxSize ?? 0,
                  onEdits: (event) => storageEdits.listener(event),
                  persistence: this._platform.persistence,
                  room: this.id,
              })
            : null;
        this._snapshot = new StorageSnapshot({
            getDoc: () => this._doc,
            keepAlive: (promise) => {
                this._platform.keepAlive(promise);
            },
            limits: this.limits,
            save: (event) => this._saveSnapshot(event),
        });

        // No listener means this room keeps no outbox. Drop rows a previous
        // listener left behind. Construction does not wait on this.
        if (!this._edits) {
            this._platform.keepAlive(
                this._platform.persistence.deleteStorageEdits(this.id).catch((error: unknown) => {
                    console.error(error);
                }),
            );
        }

        this._listeners = {
            onRoomDestroyed: (event) => onRoomDestroyed?.(event),
            onStorageDestroyed: (event) => onStorageDestroyed?.(event),
            onStorageSnapshot: (event) => {
                // Already settled when the listener returns nothing. A returned promise
                // is kept until it settles. The snapshot does not wait for it.
                this._platform.keepAlive(
                    Promise.resolve(onStorageSnapshot?.(event)).catch((error: unknown) => {
                        console.error(error);
                    }),
                );
            },
            onMessage: (event) => {
                // Already settled when the listener returns nothing. A returned promise
                // is kept until it settles. The message handler does not wait for it.
                this._platform.keepAlive(
                    Promise.resolve(onMessage?.(event)).catch((error: unknown) => {
                        console.error(error);
                    }),
                );
            },
            onUserConnected: (event) => onUserConnected?.(event),
            onUserDisconnected: (event) => onUserDisconnected?.(event),
        };

        this["~"] = {
            applyPresencePatch: this._applyPresencePatch.bind(this),
            applyStorageProcedure: this._applyStorageProcedure.bind(this),
            commitLoadedStorage: this._commitLoadedStorage.bind(this),
            close: this._close.bind(this),
            destroy: this._destroyRoom.bind(this),
            flushSnapshot: async () => {
                const status = await this._snapshot.flush();
                const updates = this._snapshot.pendingUpdates();

                return {
                    broadcast: updates.map((update): RoomEffectFrame<T> => ({
                        connectionId: SERVER_STORAGE_CONNECTION_ID,
                        data: { state: update },
                        operator: null,
                        type: "$storageUpdated",
                        user: null,
                    })),
                    status,
                };
            },
            initializeStorage: this._initializeStorage.bind(this),
            logDebug: this._logDebug.bind(this),
            message: this._message.bind(this),
            register: this._register.bind(this),
            dropStorageUpdates: this._dropStorageUpdates.bind(this),
            queueStorageFrames: this._queueStorageFrames.bind(this),
            readStorageJson: this._readStorageJson.bind(this),
            readStorageState: this._readStorageState.bind(this),
            storageDirty: () => this._snapshot.dirty || this._snapshot.hasPending,
            userConnected: this._userConnected.bind(this),
            whenReady: () => this._initialized,
        };

        this._initialize();
    }

    /**
     * @internal Opens the stored document and applies a treaty presence procedure.
     */
    private async _applyPresencePatch(params: {
        name: string;
        data: unknown;
        session: RoomPresenceSession<T>;
    }): Promise<JsonObject | null | DeferredResult<JsonObject | null>> {
        const { name, data, session } = params;
        const procedures = this.treaty._defs.procedures.presence;

        if (!procedures || !Object.hasOwn(procedures, name)) {
            throw new Error(`Unknown presence procedure "${name}"`);
        }

        const procedure = procedures[name];
        const doc = await this._doc;
        const applied = procedure.apply(data, {
            user: session.user,
            operator: session.operator,
            presence: session.presence,
            doc,
        }) as JsonObject | null | PromiseLike<JsonObject | null>;

        if (isThenable(applied)) return deferredResult(Promise.resolve(applied));

        return applied;
    }

    private async _applyStorageProcedure(params: {
        name: string;
        data: unknown;
        actor: RoomStorageActor<T>;
        getStorageJson?: () => Promise<unknown>;
    }): Promise<RoomEffects<T> | DeferredResult<LoadedStorage<T>>> {
        if (!(await this._initialized) || this._snapshot.closed) {
            return this._releaseStorage(emptyRoomEffects<T>(), params.actor);
        }

        const generation = this._snapshot.generation;
        const { name, data, actor } = params;
        const procedures = this.treaty._defs.procedures.storage;

        if (!procedures || !Object.hasOwn(procedures, name)) {
            throw new Error(`Unknown storage procedure "${name}"`);
        }

        const procedure = procedures[name];

        // The load waits off the queue. The next run writes and broadcasts.
        // A rejection rejects the host call. There is no commit on that run.
        if (procedure.prepared && procedure.load) {
            const loaded = procedure
                .load(data, {
                    user: actor.user,
                    operator: actor.operator,
                    presence: actor.presence,
                    getStorageJson: params.getStorageJson ?? (() => this._readStorageJson()),
                })
                .then((result): LoadedStorage<T> => ({
                    actor,
                    data: result.input,
                    generation,
                    name,
                    prepared: result.prepared,
                }));

            // The caller observes `loaded`. This copy only keeps the load alive.
            this._platform.keepAlive(
                loaded.then(
                    () => undefined,
                    () => undefined,
                ),
            );

            return deferredResult(loaded);
        }

        return this._commitLoadedStorage({
            actor,
            data,
            generation,
            name,
            prepared: undefined,
        });
    }

    private async _commitLoadedStorage(
        loaded: LoadedStorage<T>,
        releasePending = true,
    ): Promise<RoomEffects<T>> {
        const { actor, data, name, prepared } = loaded;
        const procedures = this.treaty._defs.procedures.storage;
        const procedure = procedures?.[name];

        if (!procedure) throw new Error(`Unknown storage procedure "${name}"`);

        const doc = await this._doc;

        // The load can outlive this room. The next register opens another one.
        if (loaded.generation !== this._snapshot.generation) {
            throw new Error("The room closed before this storage write");
        }

        this._edits?.pause(true);

        let update: string | null;

        try {
            update = this._snapshot.hold(() =>
                doc.captureUpdate(() => {
                    doc.transact(() => {
                        procedure.apply(
                            data,
                            {
                                user: actor.user,
                                operator: actor.operator,
                                presence: actor.presence,
                                doc,
                            },
                            prepared,
                        );
                    }, actor.id);
                }),
            );
        } finally {
            this._edits?.pause(false);
        }

        if (update) {
            this._edits?.reserve(doc, {
                input: this._previewStorageProcedureInput({ data, procedure }),
                operator: actor.operator,
                procedure: name,
                update,
                user: actor.user,
            });
            this._edits?.note(doc);
        }

        // A throw refuses the broadcast and does not revert the write. While the room
        // is open, a full sync and `onUserDisconnected` read this document, and the
        // snapshot store is what refuses to save it.
        this._snapshot.assertSize(doc.getEncodedState());

        // Releasing sends this update with the others already waiting. A slow hosted
        // send carries its own frame and stays off that list, so another run cannot
        // release these bytes under a different actor.
        if (releasePending && update) this._snapshot.queueUpdate(update);

        if (!update) {
            return releasePending
                ? this._releaseStorage(emptyRoomEffects<T>(), actor)
                : {
                      ...emptyRoomEffects<T>(),
                      connectionId: actor.id,
                      storageDirty: this._snapshot.dirty,
                  };
        }

        // Pending already carries this update. Releasing it here sends that copy once.
        if (releasePending) return this._releaseStorage(emptyRoomEffects<T>(), actor);

        return {
            ...emptyRoomEffects<T>(),
            broadcast: [effectFrame("$storageUpdated", { state: update }, actor)],
            connectionId: actor.id,
            storageDirty: true,
        };
    }

    /** Best-effort args preview. A throw here must not fail the write. */
    private _previewStorageProcedureInput(params: {
        data: unknown;
        procedure: TreatyProcedureLike<"storage">;
    }) {
        const { data, procedure } = params;

        try {
            const parsed = procedure.prepared
                ? data
                : procedure.config.input
                  ? parsePluvSchema(procedure.config.input, data)
                  : data;

            return previewProcedureInput(parsed);
        } catch {
            return emptyProcedureInputPreview();
        }
    }

    private async _close(session: RoomSessionSnapshot<T>): Promise<RoomEffects<T>> {
        if (!(await this._initialized)) {
            return { ...emptyRoomEffects<T>(), connectionId: session.id };
        }

        await this._emitDisconnected(session);

        return this._releaseStorage(
            {
                ...emptyRoomEffects<T>(),
                broadcast: [
                    effectFrame(
                        "$exit",
                        {
                            operator: session.operator,
                            sessionId: session.id,
                            user: session.user,
                        },
                        session,
                    ),
                ],
                closes: [session.id],
            },
            session,
        );
    }

    private async _destroyRoom(): Promise<void> {
        if (!this._uninitialize) return;

        const uninitialize = (await this._uninitialize).bind(this);

        await uninitialize();
    }

    private async _saveSnapshot(event: StorageSnapshotSaveEvent): Promise<SnapshotSaveResult> {
        const { doc, notify } = event;
        const edits = this._edits;
        const captured = edits
            ? await edits.capture(doc)
            : {
                  commit: () => Promise.resolve(),
                  encoded: doc.getEncodedState(),
              };

        // A failed stamp left drafts without a seq. Keep the previous snapshot.
        if (!captured) return { kind: "withheld" };

        const storageSize = new TextEncoder().encode(captured.encoded).length;

        if (!!this.limits.storageMaxSize && storageSize > this.limits.storageMaxSize) {
            return { kind: "oversized" };
        }

        await this._platform.persistence.setStorageState(this.id, captured.encoded);
        await captured.commit();

        if (notify) {
            void this._listeners.onStorageSnapshot({
                context: await this._getContext(),
                encodedState: captured.encoded,
                room: this.id,
            });
        }

        return { kind: "stored", encoded: captured.encoded };
    }

    private get _doc(): Promise<CrdtDocLike<any, any>> {
        if (!this._uninitialize) return this._storage.doc;

        return this._uninitialize.then(() => this._storage.doc);
    }

    private async _emitDisconnected(session: RoomSessionSnapshot<T>): Promise<void> {
        try {
            const [doc, context] = await Promise.all([this._doc, this._getContext()]);
            const encodedState = doc.getEncodedState();

            await Promise.resolve(
                this._listeners.onUserDisconnected({
                    context,
                    encodedState,
                    kind: session.kind,
                    operator: session.operator,
                    room: this.id,
                    user: session.user,
                }),
            );
        } catch (error) {
            console.error(error);
        }
    }

    private async _getAuthorizedUser(
        token: Maybe<string>,
        options: WebSocketRegisterConfig<T["platform"]>,
    ): Promise<AuthorizedIdentity<InferTreatyUser<T["treaty"]>> | null> {
        const secret = resolveIOSecret(this._secret, options);

        if (!token) return null;

        if (!secret) throw new Error("`secret` was not provided");

        const payload = await authorize({
            platform: this._platform,
            secret,
        }).decode(token);

        if (!payload) {
            this._logDebug(colors.blue("Could not decode token:"));
            this._logDebug(token);

            return null;
        }

        if (payload.room !== this.id) {
            this._logDebug(colors.blue(`Token is not authorized for room ${this.id}:`));
            this._logDebug(colors.blue("Received:"), payload.room);
            this._logDebug(token);

            return null;
        }

        const user = parsePluvSchema(this.treaty.user, payload.user) as InferTreatyUser<
            T["treaty"]
        >;

        switch (payload.kind) {
            case "operator": {
                try {
                    const operator = parseOperatorUser(payload.operator);

                    return { kind: "operator", operator, user };
                } catch {
                    this._logDebug(`${colors.blue("Operator token fails validation:")} ${token}`);

                    return null;
                }
            }
            case "user": {
                try {
                    return { kind: "user", operator: null, user };
                } catch {
                    this._logDebug(`${colors.blue("Token fails validation:")} ${token}`);

                    return null;
                }
            }
            default:
                return assertExhaustive(payload.kind);
        }
    }

    /** User context for session procedures. `.config({ context })` runs here. */
    private async _getContext(): Promise<T["context"]> {
        const context = this._context as PluvContext<T["platform"], T["context"]>;

        if (typeof context === "function") {
            const read = context as (...args: unknown[]) => MaybePromise<T["context"]>;

            return await Promise.resolve(read(...this._platform.getContextArgs(this._roomContext)));
        }

        return await Promise.resolve(context);
    }

    private _getProcedure(message: {
        type: string;
    }):
        | (typeof this._router)["_defs"]["events"][keyof (typeof this._router)["_defs"]["events"]]
        | null {
        return (
            this._router._defs.events[
                message.type as keyof (typeof this._router)["_defs"]["events"]
            ] ?? null
        );
    }

    private _initialize() {
        const promise = (async () => {
            this._logDebug(colors.blue(`Initializing room: ${this.id}`));

            if (!!this._uninitialize) {
                const uninitialize = (await this._uninitialize).bind(this);
                await uninitialize();

                this._uninitialize = null;
            }

            await this._storage.initialize();

            const doc = await this._storage.doc;

            this._snapshot.reopen();
            this._snapshot.attach(doc);
            await this._edits?.open(doc, this._storage.storageSeeded);

            const uninitialize = async (): Promise<void> => {
                if (this._teardown) return this._teardown;

                this._teardown = (async () => {
                    await this._edits?.flush();
                    // Close drops unfinished reservations. Waiting down bytes
                    // and landed left-out bytes stay, so the seal snapshot can
                    // retry them.
                    this._edits?.clearReservations();
                    await this._snapshot.seal();
                    await this._edits?.flush();
                    this._snapshot.detach();
                    this._edits?.detach();

                    const context = await this._getContext();
                    const { encodedState, refusedEmptyPersist, shouldDestroyStorage } =
                        await this._storage.destroy();

                    if (refusedEmptyPersist) {
                        this._logDebug(
                            colors.blue(
                                `Refusing to persist an unwritten document for room: ${this.id}`,
                            ),
                        );
                    }

                    await Promise.resolve(
                        this._listeners.onRoomDestroyed({
                            ...("_meta" in this._platform && !!this._platform._meta
                                ? { _meta: this._platform._meta }
                                : {}),
                            context,
                            room: this.id,
                        }),
                    );

                    if (shouldDestroyStorage) {
                        await Promise.resolve(
                            this._listeners.onStorageDestroyed({
                                ...("_meta" in this._platform && !!this._platform._meta
                                    ? { _meta: this._platform._meta }
                                    : {}),
                                context,
                                encodedState,
                                room: this.id,
                            }),
                        );
                        await this._platform.persistence.deleteStorageState(this.id);
                    }

                    this._uninitialize = null;
                })();

                try {
                    await this._teardown;
                } finally {
                    this._teardown = null;
                }

                return;
            };

            return { uninitialize };
        })();

        const pending = promise.then((result) => result.uninitialize);

        this._uninitialize = pending;
        // Open can fail before register awaits it. That await still rejects.
        // Clear it so the next register on this room starts init again.
        pending.catch(() => {
            if (this._uninitialize === pending) this._uninitialize = null;
        });
    }

    private async _readStorageJson(): Promise<unknown> {
        if (!this.treaty.storage) return null;

        if (!(await this._initialized)) return null;

        const doc = await this._doc;

        return doc.toJson();
    }

    private async _readStorageState(): Promise<IOStorageState | null> {
        if (!(await this._initialized)) return null;

        const doc = await this._doc;

        const state = this._edits
            ? await this._edits.readState(doc)
            : {
                  encodedState: doc.getEncodedState(),
                  seq: 0,
                  stateVector: doc.getStateVector(),
              };

        if (!state) return null;

        // Schema docs are not `isEmpty()` after init. An unused room still has
        // no seed, no dirty snapshot, and no assigned edit `seq`.
        if (!this._storage.storageSeeded && !this._snapshot.dirty && state.seq === 0) {
            return null;
        }

        return state;
    }

    private get _initialized(): Promise<boolean> {
        if (!this._uninitialize) return Promise.resolve(false);

        return this._uninitialize.then(() => true);
    }

    private async _initializeStorage(params: {
        input: { stateVector?: string | null; update?: string | null };
        actor: RoomJoinActor<T>;
    }): Promise<{
        changeKind: "unchanged" | "initialized" | "empty";
        state: string | null;
        storageDirty: boolean;
    }> {
        if (!(await this._initialized))
            return { changeKind: "empty", state: null, storageDirty: false };

        const { input } = params;
        const doc = await this._doc;
        const context = await this._getContext();
        const update = input.update ?? null;
        const stateVector = input.stateVector ?? null;
        const stateForClient = (encodedState: string): string => {
            if (!stateVector) return encodedState;

            return doc.encodeDiff(stateVector);
        };

        if (this._storage.storageSeeded) {
            return {
                changeKind: "unchanged",
                state: stateVector ? doc.encodeDiff(stateVector) : doc.getEncodedState(),
                storageDirty: this._snapshot.dirty,
            };
        }

        if (update) {
            const seeded = await this._seedStorage({
                actor: params.actor,
                context,
                doc,
                update,
            });

            return {
                changeKind: "initialized",
                state: stateForClient(seeded.encoded),
                storageDirty: seeded.storageDirty,
            };
        }

        const encodedState = doc.getEncodedState();

        return {
            changeKind: "empty",
            state: stateForClient(encodedState),
            storageDirty: this._snapshot.dirty,
        };
    }

    private async _seedStorage(params: {
        actor: RoomJoinActor<T>;
        context: T["context"];
        doc: CrdtDocLike<any, any>;
        update: string;
    }): Promise<{ encoded: string; storageDirty: boolean }> {
        const { actor, context, doc, update } = params;

        // A gap integrates part of these bytes. Pausing keeps that fragment off the log.
        this._edits?.pause(true);

        let encodedState: string;

        try {
            // Bytes already in the document are not a new edit.
            if (!doc.containsUpdate(update)) {
                this._edits?.reserve(doc, {
                    operator: actor.operator,
                    procedure: null,
                    update,
                    user: actor.user,
                });
            }

            encodedState = this._snapshot.hold(() =>
                doc.applyEncodedState({ update }).getEncodedState(),
            );
        } finally {
            this._edits?.pause(false);
        }

        // Admit the reserved bytes now that the apply has finished.
        this._edits?.note(doc);

        const storageSize = new TextEncoder().encode(encodedState).length;

        if (!!this.limits.storageMaxSize && storageSize > this.limits.storageMaxSize) {
            throw new Error("Storage has exceeded the size limit");
        }

        this._storage.storageSeeded = true;

        let captured: { commit: () => Promise<void>; encoded: string } | null = null;

        try {
            captured = (await this._edits?.capture(doc)) ?? null;
        } catch (error: unknown) {
            this._logDebug(error);
        }

        const encoded = captured?.encoded ?? doc.getEncodedState();
        const editsReady = captured !== null || !this._edits;

        if (
            !editsReady ||
            (!!this.limits.storageMaxSize &&
                new TextEncoder().encode(encoded).length > this.limits.storageMaxSize)
        ) {
            return { encoded, storageDirty: true };
        }

        const epoch = this._snapshot.epoch;
        const stored = await this._platform.persistence
            .setStorageState(this.id, encoded)
            .then(() => true)
            .catch((error: unknown) => {
                this._logDebug(error);

                return false;
            });

        if (stored) {
            this._snapshot.acknowledge(epoch);

            try {
                await captured?.commit();
            } catch (error: unknown) {
                this._logDebug(error);
            }

            void this._listeners.onStorageSnapshot({
                context,
                encodedState: encoded,
                room: this.id,
            });
        }

        return { encoded, storageDirty: this._snapshot.dirty };
    }

    private _logDebug(...data: unknown[]): void {
        if (this._debug) console.log(...data);
    }

    private async _message(
        session: RoomSessionSnapshot<T>,
        event: { data: unknown; type: string },
    ): Promise<RoomEffects<T> | DeferredResult<RoomEffects<T>>> {
        if (!(await this._initialized)) return this._releaseStorage(emptyRoomEffects<T>(), session);

        const context = await this._getContext();

        this._listeners.onMessage({
            ...("_meta" in this._platform && !!this._platform._meta
                ? { _meta: this._platform._meta }
                : {}),
            context,
            message: event as InferEventMessage<
                InferEventsOutput<T["events"]>,
                keyof InferEventsOutput<T["events"]>
            >,
            kind: session.kind,
            operator: session.operator,
            room: this.id,
            user: session.user,
        });

        const procedure = this._getProcedure(event);

        if (!procedure) {
            if (event.type.startsWith("$")) {
                return this._releaseStorage(emptyRoomEffects<T>(), session);
            }

            return this._releaseStorage(
                {
                    ...emptyRoomEffects<T>(),
                    broadcast: [effectFrame(event.type, event.data, session)],
                },
                session,
            );
        }

        let inputs: unknown;

        try {
            inputs = procedure.config.input
                ? parsePluvSchema(procedure.config.input, event.data)
                : event.data;
        } catch (error) {
            return this._releaseStorage({ ...emptyRoomEffects<T>(), error }, session);
        }

        const attachments: RoomAttachment[] = [];
        let presence = session.presence;
        const doc = await this._doc;
        const storageEvent = event.type === "$syncStorage" || event.type === "$updateStorage";

        if (storageEvent && this._snapshot.closed) {
            return this._releaseStorage(emptyRoomEffects<T>(), session);
        }

        let releaseNotice = false;

        const wide = this._resolverContext({
            attachments,
            context,
            doc,
            getPresence: () => presence,
            session,
            setPresence: (value) => {
                presence = value;
            },
        });
        const resolverContext = storageEvent ? wide : this._userContext(wide);
        const finish = (
            broadcast: Record<string, unknown> | null | undefined,
            self: Record<string, unknown> | null | undefined,
        ): RoomEffects<T> =>
            this._releaseStorage(
                {
                    ...emptyRoomEffects<T>(),
                    attachments,
                    broadcast: framesFromRecord(broadcast, session),
                    self: framesFromRecord(self, session),
                },
                session,
            );

        try {
            if (this._edits && event.type === "$updateStorage") {
                const data = inputs as {
                    origin?: string | null;
                    procedure?: string | null;
                    update?: string | null;
                };
                const incoming = data.update ?? null;

                if (incoming && data.origin !== "$initialized") {
                    // Reading the version throws when the bytes are not an update.
                    // This catch reports that to the sender. Bytes already in the
                    // document are a client retry. The pause below keeps the
                    // follow-up note to reservations, so skipping reserve does
                    // not take another seq.
                    if (!doc.containsUpdate(incoming)) {
                        this._edits.reserve(doc, {
                            operator: session.operator,
                            procedure: typeof data.procedure === "string" ? data.procedure : null,
                            update: incoming,
                            user: session.user,
                        });
                    }
                    // A gap integrates part of these bytes. That notice is shorter than
                    // the reservation, so recording it would report the edit twice.
                    this._edits.pause(true);
                    releaseNotice = true;
                }
            }

            const invoked = invokeProcedureResolvers({
                broadcast: () =>
                    storageEvent
                        ? this._snapshot.hold(() =>
                              procedure.config.broadcast?.(inputs, resolverContext),
                          )
                        : procedure.config.broadcast?.(inputs, resolverContext),
                self: () => procedure.config.self?.(inputs, resolverContext),
            });

            if (!invoked.ok) {
                return this._releaseStorage(
                    { ...emptyRoomEffects<T>(), attachments, error: invoked.error },
                    session,
                );
            }

            const { broadcast: broadcastResult, self: selfResult } = invoked;

            // The storage broadcast stays on this run. Other resolvers can await the
            // session manager, so this run must finish before those promises do.
            if (!storageEvent && (isThenable(broadcastResult) || isThenable(selfResult))) {
                return deferredResult(
                    Promise.all([broadcastResult, selfResult])
                        .then(([broadcast, self]) =>
                            finish(
                                broadcast as Record<string, unknown> | null,
                                self as Record<string, unknown> | null,
                            ),
                        )
                        .catch((error: unknown) =>
                            this._releaseStorage(
                                {
                                    ...emptyRoomEffects<T>(),
                                    attachments,
                                    error,
                                },
                                session,
                            ),
                        ),
                );
            }

            const [broadcast, self] = await Promise.all([broadcastResult, selfResult]);

            return finish(
                broadcast as Record<string, unknown> | null,
                self as Record<string, unknown> | null,
            );
        } catch (error) {
            return this._releaseStorage({ ...emptyRoomEffects<T>(), attachments, error }, session);
        } finally {
            if (releaseNotice) {
                this._edits?.pause(false);
                // The subscription was paused, and a repeated update does not notify.
                // Admit the reserved bytes here. Other messages do not read them.
                this._edits?.note(doc);
            }
        }
    }

    private async _register(
        ...options: keyof InferInitContextType<T["platform"]> extends never
            ? [{ token?: string }?]
            : [WebSocketRegisterConfig<T["platform"]>]
    ): Promise<RoomRegisterResult<T>> {
        const _options = (options[0] ?? {}) as WebSocketRegisterConfig<T["platform"]>;
        const { token: tokenOption, ...initRest } = _options as WebSocketRegisterConfig<
            T["platform"]
        > & { token?: string | null };
        const token = tokenOption ?? null;
        const registerConfig = {
            ...this._platform.normalizeInitContext(initRest as InferInitContextType<T["platform"]>),
            token,
        } as WebSocketRegisterConfig<T["platform"]>;

        if (this._teardown) await this._teardown;

        if (!(await this._initialized)) {
            this._initialize();
            await this._initialized;
        }

        const identity = await this._getAuthorizedUser(token, registerConfig);

        if (!identity) {
            this._logDebug(colors.blue("Authorization failed for connection"));

            return {
                encodedState: null,
                error: new Error("Not authorized"),
                kind: null,
                operator: null,
                user: null,
            };
        }

        const doc = await this._doc;
        const encodedState = doc.isEmpty() ? null : doc.getEncodedState();

        return {
            encodedState,
            error: null,
            kind: identity.kind,
            operator: identity.operator,
            user: identity.user,
        };
    }

    private _resolverContext(params: {
        attachments: RoomAttachment[];
        context: T["context"];
        doc: CrdtDocLike<any, any>;
        getPresence: () => JsonObject | null;
        session: RoomSessionSnapshot<T>;
        setPresence: (presence: JsonObject | null) => void;
    }): StorageEventContext<T> & SessionEventContext<T> & { context: T["context"] } {
        const { attachments, context, doc, getPresence, session, setPresence } = params;
        const storage = this._storage;
        const time = new Date().getTime();

        return {
            connectionId: session.id,
            context,
            doc,
            kind: session.kind,
            operator: session.operator,
            platform: this._platform,
            get presence() {
                return getPresence() as SessionEventContext<T>["presence"];
            },
            persistence: this._platform.persistence,
            set presence(presence) {
                const next = (presence ?? null) as JsonObject | null;

                setPresence(next);

                const attachment: RoomAttachment = {
                    presence: next,
                    seq: session.seq.presence,
                    sessionId: session.id,
                };
                const index = attachments.findIndex((item) => item.sessionId === session.id);

                if (index === -1) attachments.push(attachment);
                else attachments[index] = attachment;
            },
            room: this.id,
            session: {
                id: session.id,
                kind: session.kind,
                operator: session.operator,
                presence: session.presence,
                quit: session.quit,
                room: this.id,
                seq: session.seq,
                timers: { ping: session.lastPing },
                user: session.user,
            } as WebSocketSession<T>,
            sessions: [],
            get storageSeeded() {
                return storage.storageSeeded;
            },
            set storageSeeded(value: boolean) {
                storage.storageSeeded = value;
            },
            user: session.user,
            time,
        } as unknown as StorageEventContext<T> & SessionEventContext<T> & { context: T["context"] };
    }

    private async _dropStorageUpdates(frames: readonly RoomEffectFrame<T>[]): Promise<void> {
        const updates: string[] = [];

        for (const frame of frames) {
            if (frame.type !== "$storageUpdated") continue;

            const data = frame.data as { state?: unknown } | null;
            const state = data?.state;

            if (typeof state !== "string" || state.length === 0) continue;

            updates.push(state);
        }

        this._snapshot.dropUpdates(updates);
    }

    /** Keeps frames from a failed send on the pending list. Ones already queued stay once. */
    private _queueStorageFrames(frames: readonly RoomEffectFrame<T>[]): void {
        const pending = new Set(this._snapshot.pendingUpdates());

        for (const frame of frames) {
            if (frame.type !== "$storageUpdated") continue;

            const data = frame.data as { state?: unknown } | null;
            const state = data?.state;

            if (typeof state !== "string" || state.length === 0 || pending.has(state)) continue;

            this._snapshot.queueUpdate(state);
            pending.add(state);
        }
    }

    private _releaseStorage(
        effects: RoomEffects<T>,
        session: Pick<RoomSessionSnapshot<T>, "id" | "operator" | "user">,
    ): RoomEffects<T> {
        const updates = this._snapshot.pendingUpdates();
        const broadcast = updates.length
            ? [
                  ...effects.broadcast,
                  ...updates.map((update) =>
                      effectFrame("$storageUpdated", { state: update }, session),
                  ),
              ]
            : effects.broadcast;

        return {
            ...effects,
            broadcast,
            connectionId: session.id,
            storageDirty:
                this._snapshot.dirty || broadcast.some((frame) => frame.type === "$storageUpdated"),
        };
    }

    private async _userConnected(params: {
        id: string;
        encodedState: string | null;
        kind: ParticipantKind;
        operator: OperatorUser | null;
        user: InferTreatyUser<T["treaty"]>;
    }): Promise<RoomEffects<T>> {
        const { encodedState, id, kind, operator, user } = params;
        const context = await this._getContext();

        try {
            await Promise.resolve(
                this._listeners.onUserConnected({
                    context,
                    encodedState,
                    kind,
                    operator,
                    room: this.id,
                    user,
                }),
            );
        } catch (error) {
            console.error(error);
        }

        return this._releaseStorage(emptyRoomEffects<T>(), { id, operator, user });
    }

    private _userContext(
        event: SessionEventContext<T> & Pick<EventResolverContext<T>, "context" | "doc">,
    ): EventResolverContext<T> {
        return {
            connectionId: event.connectionId,
            context: event.context,
            doc: event.doc,
            kind: event.kind,
            operator: event.operator,
            get presence() {
                return event.presence;
            },
            set presence(value) {
                event.presence = value;
            },
            room: event.room,
            time: event.time,
            user: event.user,
        };
    }
}
