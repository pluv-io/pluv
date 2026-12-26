import type {
    ClientDefs,
    CreateRoomOptions,
    EnterRoomParams,
    InferClientMetadata,
    InferClientOutput,
    InferClientPresence,
    InferSchemaInput,
    PluvClient,
    PluvRoom,
    PluvRoomAddon,
    UserInfo,
    WebSocketConnection,
} from "@pluv/client";
import { MockedRoom, parsePluvSchema } from "@pluv/client";
import type { InferDoc, InferJson, InferStorage } from "@pluv/crdt";
import type {
    BroadcastProxy,
    Id,
    ParticipantKindOptions,
    ParticipantKindsOptions,
    PublicEventKey,
    RoomError,
    RoomLike,
    RoomStats,
    StorageState,
    TreatyApi,
    UpdateMyPresenceAction,
} from "@pluv/types";
import fastDeepEqual from "fast-deep-equal";
import type { Dispatch } from "react";
import {
    createContext,
    memo,
    useCallback,
    useContext,
    useEffect,
    useState,
    useSyncExternalStore,
} from "react";
import {
    getStorageReady,
    identity,
    participantKindsKey,
    useAsyncQueue,
    useDeepAsyncMemo,
    useRerender,
    useSyncExternalStoreWithSelector,
} from "./internal";
import type {
    CreateBundle,
    EventProxy,
    MockedRoomProviderProps,
    PluvProviderProps,
    PluvRoomProviderProps,
    StorageBundle,
    SubscriptionHookOptions,
} from "./types";

export type CreateBundleOptions<TSuspense extends boolean = false> = {
    addons?: readonly PluvRoomAddon<any>[];
    suspense?: TSuspense;
};

export const createBundle = <TDefs extends ClientDefs, const TSuspense extends boolean = false>(
    client: PluvClient<TDefs>,
    options: CreateBundleOptions<TSuspense> = {} as CreateBundleOptions<TSuspense>,
): CreateBundle<TDefs, TSuspense> => {
    type TRoom = TDefs;
    type TPresence = InferClientPresence<TRoom>;
    type TMetadata = InferClientMetadata<TRoom>;
    /**
     * !HACK
     * @description We'll let the context error out if client is not provided,
     * and let the users deal with it.
     * @date October 27, 2022
     */
    const PluvContext = createContext<PluvClient<TDefs>>(null as any);

    /**
     * !HACK
     * @description We'll let the context error out if the room is not provided,
     * and let the users deal with it.
     * @date November 11, 2022
     */
    const PluvRoomContext = createContext<
        RoomLike<
            TDefs["io"],
            InferDoc<TDefs["storage"]>,
            TPresence,
            InferStorage<TDefs["storage"]>,
            InferJson<TDefs["storage"]>,
            TDefs["treaty"]
        >
    >(null as any);

    const MockedRoomContext = createContext<RoomLike<
        TDefs["io"],
        InferDoc<TDefs["storage"]>,
        TPresence,
        InferStorage<TDefs["storage"]>,
        InferJson<TDefs["storage"]>,
        TDefs["treaty"]
    > | null>(null);

    const MockedRoomProvider = memo<MockedRoomProviderProps<TRoom>>((props) => {
        const { children, events, initialPresence, initialStorage, room: _room } = props;

        const [room] = useState<MockedRoom<TRoom>>(() => {
            return new MockedRoom<TRoom>(_room, {
                events,
                initialPresence,
                initialStorage,
                presence: client._defs.treaty.presence,
                storage: client._defs.storage as TDefs["storage"] | undefined,
                treaty: client._defs.treaty,
            });
        });

        return (
            <MockedRoomContext.Provider value={room}>
                <PluvRoomContext.Provider value={room}>{children}</PluvRoomContext.Provider>
            </MockedRoomContext.Provider>
        );
    });

    MockedRoomProvider.displayName = "MockedRoomProvider";

    const PluvRoomProvider = memo<PluvRoomProviderProps<TRoom>>((props) => {
        const {
            children,
            connect = true,
            debug,
            initialPresence,
            initialStorage,
            metadata,
            onAuthorizationFail,
            room: _room,
        } = props;

        const queue = useAsyncQueue();
        const rerender = useRerender();
        const mockedRoom = useContext(MockedRoomContext);

        const createRoom = useCallback((): PluvRoom<TRoom> => {
            return client.createRoom(_room, {
                addons: options.addons,
                debug,
                initialPresence,
                initialStorage,
                metadata,
                onAuthorizationFail,
            } as CreateRoomOptions<TRoom>);
        }, [_room, debug, initialPresence, initialStorage, metadata, onAuthorizationFail]);

        const [room, setRoom] = useState(() => createRoom());

        if (room.id !== _room) setRoom(createRoom());

        const resolvedMeta = useDeepAsyncMemo(async () => {
            const resolved = await Promise.resolve(
                typeof metadata === "function"
                    ? (
                          metadata as () =>
                              | InferSchemaInput<TDefs["metadata"]>
                              | Promise<InferSchemaInput<TDefs["metadata"]>>
                      )()
                    : metadata,
            );

            return room.metadata ? parsePluvSchema(room.metadata, resolved) : resolved;
        });

        useEffect(() => {
            const unsubscribe = room.subscribe.connection(() => {
                rerender();
            });

            return () => {
                unsubscribe();
            };
        }, [rerender, room]);

        useEffect(() => {
            const leaveRoom = async (): Promise<void> => {
                await queue.push(
                    client.leave(room).catch((error) => {
                        console.error(error);
                    }),
                );
            };

            if (!connect) {
                void leaveRoom();
                return () => {};
            }

            if (!resolvedMeta.isInitialized) {
                void leaveRoom();
                return () => {};
            }

            const resolved = resolvedMeta.value as TMetadata;

            void queue.push(
                client
                    .enter(
                        room,
                        ...([{ metadata: resolved }] as unknown as EnterRoomParams<
                            InferSchemaInput<TDefs["metadata"]>
                        >),
                    )
                    .catch(async (error) => {
                        console.error(error);
                        await leaveRoom();
                    }),
            );

            return () => {
                void leaveRoom();
            };
        }, [connect, queue, resolvedMeta.isInitialized, resolvedMeta.value, room]);

        return (
            <PluvRoomContext.Provider value={mockedRoom ?? room}>
                {children}
            </PluvRoomContext.Provider>
        );
    });

    PluvRoomProvider.displayName = "PluvRoomProvider";

    const PluvProvider = memo<PluvProviderProps>((props) => {
        const { children } = props;

        return <PluvContext.Provider value={client}>{children}</PluvContext.Provider>;
    });

    PluvProvider.displayName = "PluvProvider";

    const useClient = (): PluvClient<TDefs> => useContext(PluvContext);

    const useRoom = () => {
        const room = useContext(PluvRoomContext);

        if (!room)
            throw new Error(
                "Room could not be found. Component must be wrapped with PluvRoomProvider",
            );

        return room;
    };

    const throwIfStoragePending = (
        room: RoomLike<
            TDefs["io"],
            InferDoc<TDefs["storage"]>,
            TPresence,
            InferStorage<TDefs["storage"]>,
            InferJson<TDefs["storage"]>,
            TDefs["treaty"]
        >,
    ): void => {
        if (!options.suspense) return;
        if (room.getStorageLoaded()) return;

        throw getStorageReady(room);
    };

    const useBroadcast = (): BroadcastProxy<TDefs["io"]> => {
        const room = useRoom();

        return room.broadcast;
    };

    const useTreaty = (): TreatyApi<TDefs["treaty"]> => {
        const room = useRoom();

        return room.treaty;
    };

    const useCanRedo = (): boolean => {
        const room = useRoom();

        const subscribe = useCallback(
            (onStoreChange: () => void) => room.storage.subscribe(onStoreChange),
            [room],
        );

        const getSnapshot = useCallback((): boolean => room.canRedo(), [room]);

        const canRedo = useSyncExternalStoreWithSelector(
            subscribe,
            getSnapshot,
            getSnapshot,
            identity,
        );

        throwIfStoragePending(room);

        return canRedo;
    };

    const useCanUndo = (): boolean => {
        const room = useRoom();

        const subscribe = useCallback(
            (onStoreChange: () => void) => room.storage.subscribe(onStoreChange),
            [room],
        );

        const getSnapshot = useCallback((): boolean => room.canUndo(), [room]);

        const canUndo = useSyncExternalStoreWithSelector(
            subscribe,
            getSnapshot,
            getSnapshot,
            identity,
        );

        throwIfStoragePending(room);

        return canUndo;
    };

    const useConnection = <TValue extends unknown = WebSocketConnection>(
        selector = identity as (connection: WebSocketConnection) => TValue,
        hookOptions?: SubscriptionHookOptions<Id<TValue>>,
    ): Id<TValue> => {
        const room = useRoom();

        const subscribe = useCallback(
            (onStoreChange: () => void) => room.subscribe.connection(onStoreChange),
            [room],
        );

        const getSnapshot = room.getConnection.bind(room);

        const _selector = useCallback(
            (snapshot: WebSocketConnection) => selector(snapshot) as Id<TValue>,
            [selector],
        );

        return useSyncExternalStoreWithSelector(
            subscribe,
            getSnapshot,
            getSnapshot,
            _selector,
            hookOptions?.isEqual ?? fastDeepEqual,
        );
    };

    const useDoc = () => {
        const room = useRoom();

        const subscribe = useCallback(
            (onStoreChange: () => void) => {
                // Storage teardown only surfaces on the connection state, so watch both.
                const unsubscribes = [
                    room.subscribe.storageLoaded(onStoreChange),
                    room.subscribe.connection(onStoreChange),
                ];

                return () => {
                    unsubscribes.forEach((unsubscribe) => {
                        unsubscribe();
                    });
                };
            },
            [room],
        );

        const getSnapshot = room.getDoc.bind(room);

        const doc = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

        throwIfStoragePending(room);

        return doc;
    };

    const useEvent = <TType extends PublicEventKey<InferClientOutput<TRoom>>>(
        type: TType,
        callback: Parameters<EventProxy<TRoom>[TType]["useEvent"]>[0],
    ): void => {
        const room = useRoom();

        useEffect(() => {
            const unsubscribe = room.subscribe.event(type, callback);

            return () => {
                unsubscribe();
            };
        }, [callback, room, type]);
    };

    const event = new Proxy(
        {},
        {
            get(_, prop) {
                const useProxyEvent = (
                    callback: Parameters<
                        EventProxy<TRoom>[PublicEventKey<InferClientOutput<TRoom>>]["useEvent"]
                    >[0],
                ): void => {
                    return useEvent(prop as PublicEventKey<InferClientOutput<TRoom>>, callback);
                };

                return { useEvent: useProxyEvent };
            },
        },
    ) as EventProxy<TRoom>;

    const useMyPresence = <TValue extends unknown = TPresence>(
        selector = identity as (myPresence: TPresence) => TValue,
        hookOptions?: SubscriptionHookOptions<Id<TValue> | null>,
    ): [Id<TValue>, Dispatch<UpdateMyPresenceAction<TPresence>>] => {
        const room = useRoom();

        const subscribe = useCallback(
            (onStoreChange: () => void) => room.subscribe.myPresence(onStoreChange),
            [room],
        );

        const getSnapshot = room.getMyPresence.bind(room);

        const _selector = useCallback(
            (snapshot: TPresence) => selector(snapshot) as Id<TValue>,
            [selector],
        );

        const myPresence = useSyncExternalStoreWithSelector(
            subscribe,
            getSnapshot,
            getSnapshot,
            _selector,
            hookOptions?.isEqual ?? fastDeepEqual,
        );

        return [myPresence, room.updateMyPresence.bind(room)];
    };

    const useMyself = <TValue extends unknown = UserInfo<TDefs["io"], TPresence>>(
        selector = identity as (myself: Id<UserInfo<TDefs["io"], TPresence>>) => TValue,
        hookOptions?: SubscriptionHookOptions<Id<TValue> | null>,
    ): Id<TValue> | null => {
        const room = useRoom();

        const subscribe = useCallback(
            (onStoreChange: () => void) => room.subscribe.myself(onStoreChange),
            [room],
        );

        const getSnapshot = room.getMyself.bind(room);

        const _selector = useCallback(
            (snapshot: Id<UserInfo<TDefs["io"], TPresence>> | null) => {
                return !snapshot ? null : (selector(snapshot) as Id<TValue>);
            },
            [selector],
        );

        return useSyncExternalStoreWithSelector(
            subscribe,
            getSnapshot,
            getSnapshot,
            _selector,
            hookOptions?.isEqual ?? fastDeepEqual,
        );
    };

    const useOther = <TValue extends unknown = UserInfo<TDefs["io"], TPresence>>(
        userId: string,
        selector = identity as (other: UserInfo<TDefs["io"], TPresence>) => TValue,
        hookOptions?: SubscriptionHookOptions<TValue | null> & ParticipantKindOptions,
    ): TValue | null => {
        const room = useRoom();
        const kind = hookOptions?.kind;

        const subscribe = useCallback(
            (onStoreChange: () => void) => {
                return room.subscribe.other(
                    userId,
                    onStoreChange,
                    kind === undefined ? undefined : { kind },
                );
            },
            [kind, room, userId],
        );

        const getSnapshot = useCallback(
            () => room.getOther(userId, kind === undefined ? undefined : { kind }),
            [kind, room, userId],
        );

        const _selector = useCallback(
            (snapshot: Id<UserInfo<TDefs["io"], TPresence>> | null) => {
                return !snapshot ? null : (selector(snapshot) as TValue);
            },
            [selector],
        );

        return useSyncExternalStoreWithSelector(
            subscribe,
            getSnapshot,
            getSnapshot,
            _selector,
            hookOptions?.isEqual ?? fastDeepEqual,
        );
    };

    const useOthers = <TValue extends unknown = readonly UserInfo<TDefs["io"], TPresence>[]>(
        selector = identity as (other: readonly Id<UserInfo<TDefs["io"], TPresence>>[]) => TValue,
        hookOptions?: SubscriptionHookOptions<TValue> & ParticipantKindsOptions,
    ): TValue => {
        const room = useRoom();
        const kindsKey = participantKindsKey.toKey(hookOptions?.kinds);

        const subscribe = useCallback(
            (onStoreChange: () => void) => {
                return room.subscribe.others(onStoreChange, participantKindsKey.fromKey(kindsKey));
            },
            [kindsKey, room],
        );

        const getSnapshot = useCallback(
            () => room.getOthers(participantKindsKey.fromKey(kindsKey)),
            [kindsKey, room],
        );

        return useSyncExternalStoreWithSelector(
            subscribe,
            getSnapshot,
            getSnapshot,
            selector as (other: readonly Id<UserInfo<TDefs["io"], TPresence>>[]) => TValue,
            hookOptions?.isEqual ?? fastDeepEqual,
        );
    };

    const useRedo = () => {
        const room = useRoom();

        throwIfStoragePending(room);

        return room.redo.bind(room);
    };

    const useRoomError = (callback: (error: RoomError) => void): void => {
        const room = useRoom();

        useEffect(() => {
            const unsubscribe = room.subscribe.error(callback);

            return () => {
                unsubscribe();
            };
        }, [callback, room]);
    };

    const useRoomStats = <TValue extends unknown = RoomStats>(
        selector = identity as (stats: RoomStats) => TValue,
        hookOptions?: SubscriptionHookOptions<TValue> & ParticipantKindsOptions,
    ): TValue => {
        const room = useRoom();
        const kindsKey = participantKindsKey.toKey(hookOptions?.kinds);

        const subscribe = useCallback(
            (onStoreChange: () => void) => room.subscribe.roomStats(onStoreChange),
            [room],
        );

        const getSnapshot = useCallback(
            () => room.getRoomStats(participantKindsKey.fromKey(kindsKey)),
            [kindsKey, room],
        );

        return useSyncExternalStoreWithSelector(
            subscribe,
            getSnapshot,
            getSnapshot,
            selector as (stats: RoomStats) => TValue,
            hookOptions?.isEqual ?? fastDeepEqual,
        );
    };

    const useStorageData = <TData, TSelected = TData>(
        subscribe: (onStoreChange: () => void) => () => void,
        getSnapshot: () => TData | null,
        selector: (data: TData) => TSelected = identity as (data: TData) => TSelected,
        hookOptions?: SubscriptionHookOptions<TSelected | null>,
    ): TSelected | null => {
        const room = useRoom();
        const rerender = useRerender();

        useEffect(() => {
            let storageState: StorageState | null = null;

            const unsubscribes = [
                room.subscribe.storageLoaded(() => {
                    rerender();
                }),
                // `storageLoaded` never fires on teardown, so watch the storage state too.
                room.subscribe.connection(({ storage: storageInfo }) => {
                    if (storageInfo.state === storageState) return;

                    storageState = storageInfo.state;

                    rerender();
                }),
            ];

            return () => {
                unsubscribes.forEach((unsubscribe) => {
                    unsubscribe();
                });
            };
        }, [rerender, room]);

        const _selector = useCallback(
            (snapshot: TData | null) => {
                return snapshot === null ? null : selector(snapshot);
            },
            [selector],
        );

        const data = useSyncExternalStoreWithSelector(
            subscribe,
            getSnapshot,
            getSnapshot,
            _selector,
            hookOptions?.isEqual ?? fastDeepEqual,
        );

        throwIfStoragePending(room);

        if (data === null && options.suspense) {
            throw new Error("Storage is loaded but the requested data is missing");
        }

        return data;
    };

    const useRawStorageField = <TKey extends keyof InferStorage<TDefs["storage"]>>(
        key: TKey,
    ): InferStorage<TDefs["storage"]>[TKey] | null => {
        const room = useRoom();

        const subscribe = useCallback(
            (onStoreChange: () => void) => {
                const unsubscribes = [
                    room.storage[key].subscribe(() => {
                        onStoreChange();
                    }),
                    room.subscribe.storageLoaded(onStoreChange),
                    room.subscribe.connection(onStoreChange),
                ];

                return () => {
                    unsubscribes.forEach((unsubscribe) => {
                        unsubscribe();
                    });
                };
            },
            [key, room],
        );

        const getSnapshot = useCallback((): InferStorage<TDefs["storage"]>[TKey] | null => {
            return room.storage[key].getRawField();
        }, [key, room]);

        const sharedType = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

        throwIfStoragePending(room);

        if (sharedType === null && options.suspense) {
            throw new Error("Storage is loaded but the requested field is missing");
        }

        return sharedType;
    };

    const storage = new Proxy(
        {
            useData: <TSelected = InferJson<TDefs["storage"]>,>(
                selector: (data: InferJson<TDefs["storage"]>) => TSelected = identity as (
                    data: InferJson<TDefs["storage"]>,
                ) => TSelected,
                hookOptions?: SubscriptionHookOptions<TSelected | null>,
            ) => {
                const room = useRoom();

                const subscribe = useCallback(
                    (onStoreChange: () => void) => room.storage.subscribe(onStoreChange),
                    [room],
                );

                const getSnapshot = useCallback((): InferJson<TDefs["storage"]> | null => {
                    return room.storage.getData();
                }, [room]);

                return useStorageData(subscribe, getSnapshot, selector, hookOptions);
            },
        },
        {
            get(target, prop, receiver) {
                if (typeof prop !== "string" || prop in target) {
                    return Reflect.get(target, prop, receiver);
                }

                const key = prop as keyof InferJson<TDefs["storage"]> &
                    keyof InferStorage<TDefs["storage"]>;

                return {
                    useData: <TSelected = InferJson<TDefs["storage"]>[typeof key],>(
                        selector: (
                            data: InferJson<TDefs["storage"]>[typeof key],
                        ) => TSelected = identity as (
                            data: InferJson<TDefs["storage"]>[typeof key],
                        ) => TSelected,
                        hookOptions?: SubscriptionHookOptions<TSelected | null>,
                    ) => {
                        const room = useRoom();

                        const subscribe = useCallback(
                            (onStoreChange: () => void) =>
                                room.storage[key].subscribe(onStoreChange),
                            [room],
                        );

                        const getSnapshot = useCallback(():
                            | InferJson<TDefs["storage"]>[typeof key]
                            | null => {
                            return room.storage[key].getData();
                        }, [room]);

                        return useStorageData(subscribe, getSnapshot, selector, hookOptions);
                    },
                    useRawField: () => useRawStorageField(key),
                };
            },
        },
    ) as StorageBundle<InferJson<TDefs["storage"]>, InferStorage<TDefs["storage"]>, TSuspense>;

    const useTransact = () => {
        const room = useRoom();

        throwIfStoragePending(room);

        return room.transact.bind(room);
    };

    const useUndo = () => {
        const room = useRoom();

        throwIfStoragePending(room);

        return room.undo.bind(room);
    };

    return {
        // components
        MockedRoomProvider,
        PluvProvider,
        PluvRoomProvider,

        // proxies
        event,
        storage,

        // hooks
        useBroadcast,
        useCanRedo,
        useCanUndo,
        useClient,
        useConnection,
        useDoc,
        useEvent,
        useMyPresence,
        useMyself,
        useOther,
        useOthers,
        useRedo,
        useRoom,
        useRoomError,
        useRoomStats,
        useTreaty,
        useTransact,
        useUndo,
    } as CreateBundle<TRoom, TSuspense>;
};
