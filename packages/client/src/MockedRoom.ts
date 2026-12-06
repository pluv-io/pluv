import type { InferDoc, InferJson, InferStorage } from "@pluv/crdt";
import type {
    BroadcastProxy,
    CrdtDocLike,
    EventNotifierSubscriptionCallback,
    EventProxy,
    Id,
    IOEventMessage,
    ListUsersOptions,
    ListUsersResult,
    OtherSubscriptionCallback,
    OthersSubscriptionCallback,
    PresenceProcedureProxy,
    ServerRoomProxy,
    RoomError,
    RoomErrorSubscriptionCallback,
    RoomEventListenerMap,
    OperatorUser,
    ParticipantKind,
    ParticipantKindOptions,
    ParticipantKindsOptions,
    RoomLike,
    RoomStats,
    StateNotifierSubjects,
    StorageProcedureProxy,
    StorageProxy,
    StorageRootSubscriptionCallback,
    StorageSubscriptionCallback,
    SubscribeProxy,
    SubscriptionCallback,
    UpdateMyPresenceAction,
    UserInfo,
    WebSocketConnection,
    WebSocketState,
} from "@pluv/types";
import { ConnectionState, StorageState } from "@pluv/types";
import { makeSubject, subscribe } from "wonka";
import type { ClientDefs } from "./ClientDefs";
import type { CrdtManagerOptions } from "./CrdtManager";
import { CrdtManager } from "./CrdtManager";
import { CrdtNotifier } from "./CrdtNotifier";
import { EventNotifier } from "./EventNotifier";
import { StateNotifier } from "./StateNotifier";
import type { UsersManagerConfig } from "./UsersManager";
import { UsersManager } from "./UsersManager";
import { UsersNotifier } from "./UsersNotifier";
import { MAX_PRESENCE_SIZE_BYTES } from "./constants";
import { createNamedProcedureProxy } from "./createNamedProcedureProxy";
import type {
    InferClientInput,
    InferClientOutput,
    InferClientPresence,
    InternalSubscriptions,
    PluvClientLimits,
} from "./types";
import { assertExhaustive, sequenceCommit } from "./utils";

export type MockedRoomEvents<TDefs extends ClientDefs = ClientDefs> = Partial<{
    [P in keyof InferClientInput<TDefs>]: (
        data: Id<InferClientInput<TDefs>[P]>,
    ) => Partial<InferClientOutput<TDefs>>;
}>;

export type MockedRoomConfig<TDefs extends ClientDefs = ClientDefs> = {
    events?: MockedRoomEvents<TDefs>;
    limits?: PluvClientLimits;
    myself?: {
        connectionId?: string;
        data: UserInfo<TDefs["io"], InferClientPresence<TDefs>>["data"];
        kind?: ParticipantKind;
        operator?: OperatorUser | null;
    };
    treaty: TDefs["treaty"];
} & Pick<CrdtManagerOptions<TDefs["storage"]>, "initialStorage" | "storage"> &
    Omit<UsersManagerConfig<InferClientPresence<TDefs>>, "limits">;

const participantOrder = (kind: ParticipantKind): number => {
    switch (kind) {
        case "user":
            return 0;
        case "operator":
            return 1;
        default:
            return assertExhaustive(kind);
    }
};

export class MockedRoom<TDefs extends ClientDefs = ClientDefs> implements RoomLike<
    TDefs["io"],
    InferDoc<TDefs["storage"]>,
    InferClientPresence<TDefs>,
    InferStorage<TDefs["storage"]>,
    InferJson<TDefs["storage"]>,
    TDefs["treaty"]
> {
    public readonly id: string;

    private readonly _crdtManager: CrdtManager<TDefs["storage"]>;
    private readonly _crdtNotifier = new CrdtNotifier<InferJson<TDefs["storage"]>>();
    private readonly _eventNotifier = new EventNotifier<TDefs["io"]>();
    private readonly _errorSubject = makeSubject<RoomError>();
    private readonly _events?: MockedRoomEvents<TDefs>;
    private readonly _limits: PluvClientLimits;
    private readonly _usersNotifier = new UsersNotifier<TDefs["io"], InferClientPresence<TDefs>>();
    private readonly _treaty: TDefs["treaty"];
    // Local sequences. `presence` drops an older resolver result once a newer call has started.
    private _seq = { presence: 0 };
    /** Prepared commits wait here so an earlier call writes before a later one. */
    private _storageCommits: Promise<void> = Promise.resolve();
    private _state: WebSocketState<TDefs["io"]> = {
        authorization: {
            token: null,
            user: null,
            kind: "user",
            operator: null,
        },
        connection: {
            attempts: 0,
            id: null,
            state: ConnectionState.Untouched,
        },
        storage: {
            state: StorageState.Unavailable,
        },
        webSocket: null,
    };
    private readonly _stateNotifier = new StateNotifier<TDefs["io"], InferClientPresence<TDefs>>();
    private readonly _subscriptions: InternalSubscriptions = {
        observeCrdt: null,
    };
    private readonly _usersManager: UsersManager<TDefs["io"], InferClientPresence<TDefs>>;

    constructor(room: string, options: MockedRoomConfig<TDefs>) {
        const {
            events,
            initialPresence,
            initialStorage,
            limits,
            myself,
            presence,
            storage,
            treaty,
        } = options;

        this.id = room;

        this._events = events;
        this._limits = {
            presenceMaxSize: MAX_PRESENCE_SIZE_BYTES,
            ...limits,
        };
        this._treaty = treaty;
        this._usersManager = new UsersManager<TDefs["io"], InferClientPresence<TDefs>>({
            initialPresence,
            limits: this._limits,
            presence,
        });

        if (myself) {
            const connectionId = myself.connectionId ?? "mocked";
            const kind = myself.kind ?? "user";

            this._usersManager.setMyself({
                connectionId,
                data: myself.data,
                kind,
                operator: myself.operator,
                presence: initialPresence as InferClientPresence<TDefs> | undefined,
            });
            this._state.authorization.user = myself.data;
            this._state.authorization.kind = kind;
            this._state.authorization.operator = myself.operator ?? null;
            this._state.connection.id = connectionId;
            this._state.connection.state = ConnectionState.Open;
        }

        this._publishRoomStats();

        this._crdtManager = new CrdtManager<TDefs["storage"]>({
            initialStorage,
            storage,
        });

        this._observeCrdt();
    }

    public addEventListener<TKind extends keyof RoomEventListenerMap>(
        kind: TKind,
        handler: RoomEventListenerMap[TKind],
    ): () => void {
        return () => undefined;
    }

    public broadcast = new Proxy(
        async <TEvent extends keyof InferClientInput<TDefs>>(
            event: TEvent,
            data: Id<InferClientInput<TDefs>[TEvent]>,
        ): Promise<void> => {
            this._simulateEvent(event, data);
        },
        {
            get(fn, prop) {
                return async (data: Id<InferClientInput<TDefs>[any]>): Promise<void> => {
                    return await fn(prop, data);
                };
            },
        },
    ) as BroadcastProxy<TDefs["io"]>;

    public canRedo = (): boolean => {
        return this._crdtManager.doc.canRedo();
    };

    public canUndo = (): boolean => {
        return this._crdtManager.doc.canUndo();
    };

    public getConnection = (): WebSocketConnection => {
        // Create a read-only clone of the connection state
        return Object.freeze(JSON.parse(JSON.stringify(this._state.connection)));
    };

    public getDoc(): CrdtDocLike<
        InferDoc<TDefs["storage"]>,
        InferStorage<TDefs["storage"]>,
        InferJson<TDefs["storage"]>
    > {
        return this._crdtManager.doc;
    }

    public getMyPresence = (): InferClientPresence<TDefs> => {
        return this._usersManager.myPresence;
    };

    public getMyself = (): Id<UserInfo<TDefs["io"], InferClientPresence<TDefs>>> | null => {
        return this._usersManager.myself;
    };

    public getOther = (
        userId: string,
        options?: ParticipantKindOptions,
    ): Id<UserInfo<TDefs["io"], InferClientPresence<TDefs>>> | null => {
        return this._usersManager.getOther(userId, options);
    };

    public getOtherByConnectionId = (
        connectionId: string,
        options?: ParticipantKindsOptions,
    ): Id<UserInfo<TDefs["io"], InferClientPresence<TDefs>>> | null => {
        return this._usersManager.getOtherByConnectionId(connectionId, options);
    };

    public getOthers = (
        options?: ParticipantKindsOptions,
    ): readonly Id<UserInfo<TDefs["io"], InferClientPresence<TDefs>>>[] => {
        return this._usersManager.getOthers(options);
    };

    /**
     * Occupancy of mocked people currently tracked in this room. Empty until
     * occupants exist (`setMyself` / extra connections); MockedRoomProvider
     * does not seed them.
     */
    public getRoomStats = (options?: ParticipantKindsOptions): RoomStats => {
        return this._usersManager.getOccupancy(options);
    };

    public getStorage = <TKey extends keyof InferStorage<TDefs["storage"]>>(
        type: TKey,
    ): InferStorage<TDefs["storage"]>[TKey] | null => {
        const sharedType = this._crdtManager.get(type);

        if (typeof sharedType === "undefined") return null;

        return sharedType;
    };

    /**
     * The document for this connection.
     * Once the connection is gone, there is no document.
     */
    public getStorageJson(): InferJson<TDefs["storage"]> | null;
    public getStorageJson<TKey extends keyof InferJson<TDefs["storage"]>>(
        type: TKey,
    ): InferJson<TDefs["storage"]>[TKey] | null;
    public getStorageJson<TKey extends keyof InferJson<TDefs["storage"]>>(type?: TKey) {
        if (this._state.connection.id === null) return null;
        if (typeof type === "undefined") return this._crdtManager.doc.toJson();

        return this._crdtManager.doc.toJson(type);
    }

    public getStorageLoaded(): boolean {
        return true;
    }

    /**
     * Identity page of mocked people currently tracked in this room. Empty until
     * occupants exist; MockedRoomProvider does not seed them. Not a real
     * listUsers protocol (no limit/cursor paging).
     */
    public listUsers = (options: ListUsersOptions = {}): Promise<ListUsersResult<TDefs["io"]>> => {
        const kinds = new Set<ParticipantKind>(options.kinds ?? ["user"]);
        const myself = this._usersManager.myself;
        const users = [
            ...(myself && kinds.has(myself.kind) ? [myself] : []),
            ...this._usersManager.getOthers({ kinds: [...kinds] }),
        ]
            .map((person) => ({
                data: person.data,
                kind: person.kind,
                operator: person.operator,
            }))
            .toSorted((left, right) => {
                const byKind = participantOrder(left.kind) - participantOrder(right.kind);

                if (byKind !== 0) return byKind;

                const a = String(left.data.id);
                const b = String(right.data.id);

                if (a < b) return -1;
                if (a > b) return 1;

                return 0;
            });
        const last = users.at(-1);

        return Promise.resolve({
            success: true,
            pageInfo: {
                endCursor: last ? { kind: last.kind, id: String(last.data.id) } : null,
                hasNextPage: false,
                totalCount: users.length,
            },
            users,
        });
    };

    /**
     * Test stand-in for `PluvRoom.server`. Runs the local treaty when resolvers
     * are present. A schema-only treaty throws on an unknown procedure.
     */
    public readonly server = {
        presence: createNamedProcedureProxy((name, data) => this._invokeServerPresence(name, data)),
        storage: createNamedProcedureProxy((name, data) => this._invokeServerStorage(name, data)),
    } as ServerRoomProxy<TDefs["treaty"], InferClientPresence<TDefs> | null>;

    public presence = new Proxy(
        async (name: string, data: unknown): Promise<void> => {
            await this._runPresenceProcedure(name, data);
        },
        {
            get(fn, prop) {
                return (data: unknown): Promise<void> => fn(prop as string, data);
            },
        },
    ) as PresenceProcedureProxy<TDefs["treaty"]["_defs"]["procedures"]["presence"]>;

    public redo = (): void => {
        this._crdtManager.doc.redo();
    };

    public storage = new Proxy(
        (name: string, data: unknown): void => {
            this._runStorageProcedure(name, data);
        },
        {
            get(fn, prop) {
                return (data: unknown): void => fn(prop as string, data);
            },
        },
    ) as StorageProcedureProxy<TDefs["treaty"]["_defs"]["procedures"]["storage"]>;

    public storageRoot = (fn: (value: InferJson<TDefs["storage"]>) => void): (() => void) => {
        return this._crdtNotifier.subcribeRoot(fn);
    };

    public subscribe = new Proxy(
        <TSubject extends keyof StateNotifierSubjects<TDefs["io"], InferClientPresence<TDefs>>>(
            name: TSubject,
            callback: SubscriptionCallback<TDefs["io"], InferClientPresence<TDefs>, TSubject>,
        ): (() => void) => {
            return this._stateNotifier.subscribe(name, callback);
        },
        {
            get: (fn, prop) => {
                if (prop === "connection") {
                    return (
                        callback: SubscriptionCallback<
                            TDefs["io"],
                            InferClientPresence<TDefs>,
                            "connection"
                        >,
                    ) => {
                        return fn("connection", callback);
                    };
                }

                if (prop === "error") {
                    return (callback: RoomErrorSubscriptionCallback): (() => void) => {
                        const subscription = subscribe(callback)(this._errorSubject.source);

                        return () => {
                            subscription.unsubscribe();
                        };
                    };
                }

                if (prop === "myPresence") {
                    return (
                        callback: SubscriptionCallback<
                            TDefs["io"],
                            InferClientPresence<TDefs>,
                            "my-presence"
                        >,
                    ) => {
                        return fn("my-presence", callback);
                    };
                }

                if (prop === "myself") {
                    return (
                        callback: SubscriptionCallback<
                            TDefs["io"],
                            InferClientPresence<TDefs>,
                            "myself"
                        >,
                    ) => {
                        return fn("myself", callback);
                    };
                }

                if (prop === "others") {
                    return (
                        callback: OthersSubscriptionCallback<
                            TDefs["io"],
                            InferClientPresence<TDefs>
                        >,
                        options?: ParticipantKindsOptions,
                    ) => {
                        return this._usersNotifier.subscribeOthers((_listed, event) => {
                            const others = this._usersManager.getOthers(options);

                            if (event.kind === "sync") {
                                callback(others, { kind: "sync", users: others });
                                return;
                            }

                            callback(others, event);
                        }, options);
                    };
                }

                if (prop === "roomStats") {
                    return (
                        callback: SubscriptionCallback<
                            TDefs["io"],
                            InferClientPresence<TDefs>,
                            "roomStats"
                        >,
                    ) => {
                        return fn("roomStats", callback);
                    };
                }

                if (prop === "storageLoaded") {
                    return (
                        callback: SubscriptionCallback<
                            TDefs["io"],
                            InferClientPresence<TDefs>,
                            "storage-loaded"
                        >,
                    ) => {
                        return fn("storage-loaded", callback);
                    };
                }

                if (prop === "event") return this._event;
                if (prop === "other") return this._other;
                if (prop === "storage") return this.#_storage;

                throw new Error(`Unknown subscription: ${String(prop)}`);
            },
        },
    ) as SubscribeProxy<TDefs["io"], InferClientPresence<TDefs>, InferJson<TDefs["storage"]>>;

    public transact = (
        fn: (storage: InferStorage<TDefs["storage"]>) => void,
        origin?: string,
    ): void => {
        const _origin = origin ?? this._state.connection.id;
        const crdtManager = this._crdtManager;

        /**
         * !HACK
         * @description Don't transact anything if there is no origin, because
         * that means the user isn't connected yet. This will mean events are
         * lost unfortunately.
         * @date September 23, 2023
         */
        if (typeof _origin !== "string") return;
        if (!crdtManager) return;

        crdtManager.doc.transact(() => {
            const storage = crdtManager.doc.get();

            fn(storage);
        }, _origin);
    };

    public undo = (): void => {
        this._crdtManager.doc.undo();
    };

    public updateMyPresence = (
        presence: UpdateMyPresenceAction<InferClientPresence<TDefs>>,
    ): void => {
        this._applyMyPresence(presence);
    };

    private _applyMyPresence(presence: UpdateMyPresenceAction<InferClientPresence<TDefs>>): void {
        const newPresence =
            typeof presence === "function" ? presence(this.getMyPresence()) : presence;

        this._usersManager.updateMyPresence(newPresence);

        const myPresence = this._usersManager.myPresence;
        const myself = this._usersManager.myself ?? null;

        this._stateNotifier.subjects["my-presence"].next(myPresence);
        if (!!myself) this._stateNotifier.subjects["myself"].next(myself);
    }

    private _event = new Proxy(
        // oxlint-disable-next-line typescript/no-unnecessary-type-parameters
        <TEvent extends keyof InferClientOutput<TDefs>>(
            event: TEvent,
            callback: EventNotifierSubscriptionCallback<TDefs["io"], any>,
        ): (() => void) => this._eventNotifier.subscribe(event, callback),
        {
            get(fn, prop) {
                return (
                    callback: EventNotifierSubscriptionCallback<TDefs["io"], any>,
                ): (() => void) => fn(prop as any, callback);
            },
        },
    ) as EventProxy<TDefs["io"]>;

    private _observeCrdt(): void {
        this._subscriptions.observeCrdt?.();

        if (!this._crdtManager) return;

        const unsubscribe = this._crdtManager.doc.subscribe((event) => {
            const origin = event.origin ?? null;

            if (!this._crdtManager) return;
            if (origin === "$storageUpdated") return;

            const sharedTypes = this._crdtManager.doc.get();

            const storageRoot = Object.keys(sharedTypes).reduce(
                (acc, prop) => {
                    if (!this._crdtManager) return acc;

                    const serialized = this._crdtManager.doc.toJson(prop);

                    this._crdtNotifier.subject(prop).next(serialized);

                    acc[prop as keyof InferStorage<TDefs["storage"]>] = serialized;

                    return acc;
                },
                {} as InferJson<TDefs["storage"]>,
            );

            this._crdtNotifier.rootSubject.next(storageRoot);
        });

        this._subscriptions.observeCrdt = unsubscribe;
    }

    private _publishRoomStats(): void {
        this._stateNotifier.subjects.roomStats.next(this._usersManager.getOccupancy());
    }

    private _other = (
        userId: string,
        callback: OtherSubscriptionCallback<TDefs["io"], InferClientPresence<TDefs>>,
        options?: ParticipantKindOptions,
    ): (() => void) => {
        return this._usersNotifier.subscribeOther(userId, callback, options);
    };

    private async _invokeServerPresence(
        name: string,
        data: unknown,
    ): Promise<InferClientPresence<TDefs> | null> {
        if (!this._usersManager.myself) {
            throw new Error("Cannot run a treaty procedure before the local user is available");
        }

        await this._runPresenceProcedure(name, data);

        return this.getMyPresence();
    }

    private async _invokeServerStorage(name: string, data: unknown): Promise<void> {
        if (!this._usersManager.myself) {
            throw new Error("Cannot run a treaty procedure before the local user is available");
        }

        if (!this.getStorageLoaded()) {
            throw new Error("Cannot run a treaty storage procedure until storage is loaded");
        }

        this._runStorageProcedure(name, data);
        await this._storageCommits;
    }

    private async _runPresenceProcedure(name: string, data: unknown): Promise<void> {
        const procedures = this._treaty._defs.procedures.presence;

        if (!procedures || !Object.hasOwn(procedures, name)) {
            throw new Error(`Unknown presence procedure "${name}"`);
        }

        const procedure = procedures[name];
        const myself = this._usersManager.myself;

        if (!myself) {
            throw new Error("Cannot run a treaty procedure before the local user is available");
        }

        const doc = this._crdtManager.doc;
        const seq = ++this._seq.presence;
        const patch = await procedure.apply(data, {
            user: myself.data,
            operator: myself.operator,
            presence: this.getMyPresence(),
            doc,
        });

        if (seq !== this._seq.presence) return;

        this._applyMyPresence(patch as InferClientPresence<TDefs>);
    }

    private _runStorageProcedure(name: string, data: unknown): void {
        const origin = this._state.connection.id ?? "mocked";
        const procedures = this._treaty._defs.procedures.storage;

        if (!procedures || !Object.hasOwn(procedures, name)) {
            throw new Error(`Unknown storage procedure "${name}"`);
        }

        const procedure = procedures[name];
        const myself = this._usersManager.myself;

        if (!myself) {
            throw new Error("Cannot run a treaty procedure before the local user is available");
        }

        const presence = this.getMyPresence();
        const commit = (loaded?: { input: unknown; prepared: unknown }): void => {
            // Silent. This storage is not synced yet, so the write would not land.
            if (!this.getStorageLoaded()) return;

            const doc = this._crdtManager.doc;
            const apply = (): void => {
                procedure.apply(
                    loaded ? loaded.input : data,
                    {
                        user: myself.data,
                        operator: myself.operator,
                        presence,
                        doc,
                    },
                    loaded?.prepared,
                );
            };

            if (procedure.config.transact === false) {
                apply();

                return;
            }

            this.transact(() => {
                apply();
            }, origin);
        };

        if (!procedure.prepared || !procedure.load) {
            commit(undefined);

            return;
        }

        // Commits that already started. This read waits for those, then reads the way the room always does.
        const earlierCommits = this._storageCommits;
        const loading = procedure.load(data, {
            user: myself.data,
            operator: myself.operator,
            presence,
            getStorageJson: () => earlierCommits.then(() => this.getStorageJson()),
        });

        this._storageCommits = sequenceCommit({
            tail: earlierCommits,
            ready: loading,
            commit,
        });
    }

    private _simulateEvent<TEvent extends keyof InferClientInput<TDefs>>(
        event: TEvent,
        data: Id<InferClientInput<TDefs>[TEvent]>,
    ) {
        if (!this._events) return;

        const type = event.toString();
        const resolver = this._events[type as TEvent];

        if (!resolver) return;

        const result = resolver(data);

        Object.keys(result).forEach((outputType) => {
            const _type = outputType as keyof Partial<InferClientOutput<TDefs>>;
            const outputData = result[_type] as any;

            if (!outputData) return;

            this._eventNotifier.subject(_type).next({
                connectionId: this._state.connection.id,
                data: outputData,
                operator: this._state.authorization.operator,
                room: this.id,
                type: _type,
                user: this._state.authorization.user,
            } as Id<IOEventMessage<TDefs["io"], typeof _type>>);
        });
    }

    #_storage = new Proxy(
        <TKey extends keyof InferJson<TDefs["storage"]>>(
            key: TKey,
            callback: StorageSubscriptionCallback<InferJson<TDefs["storage"]>, TKey>,
        ): (() => void) => this._crdtNotifier.subscribe(key, callback),
        {
            get: (fn, prop) => {
                type _Json = InferJson<TDefs["storage"]>;

                if (!!prop) {
                    return (callback: StorageRootSubscriptionCallback<_Json>) => {
                        return this._crdtNotifier.subcribeRoot(callback);
                    };
                }

                return (callback: StorageSubscriptionCallback<_Json, keyof _Json>) => {
                    return fn(prop as keyof InferJson<TDefs["storage"]>, callback);
                };
            },
        },
    ) as StorageProxy<InferJson<TDefs["storage"]>>;
}
