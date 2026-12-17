import type { AbstractPersistence } from "./AbstractPersistence";
import type { AbstractPubSub } from "./AbstractPubSub";
import type { AbstractWebSocket, InferWebSocketSource } from "./AbstractWebSocket";
import type { JWTEncodeParams } from "./authorize";
import { Persistence } from "./Persistence";
import { PubSub } from "./PubSub";
import type { ResolvedPluvIOAuthorize, WebSocketSerializedState } from "./types";
import { oneLine } from "./utils";

export type InferPlatformWebSocketType<TPlatform extends AbstractPlatform<any, any, any, any>> =
    TPlatform extends AbstractPlatform<infer IAbstractWebSocket, any, any, any>
        ? IAbstractWebSocket
        : never;

export type InferPlatformWebSocketSource<TPlatform> =
    TPlatform extends AbstractPlatform<infer IAbstractWebSocket, any, any, any>
        ? InferWebSocketSource<IAbstractWebSocket>
        : never;

export type InferInitContextType<TPlatform extends AbstractPlatform<any, any, any, any>> =
    TPlatform extends AbstractPlatform<any, infer IInitContext, any, any> ? IInitContext : never;

export type InferRoomContextType<TPlatform extends AbstractPlatform<any, any, any, any>> =
    TPlatform extends AbstractPlatform<any, any, infer IRoomContext, any> ? IRoomContext : never;

declare const contextArgs: unique symbol;

/** Arguments for `.config({ context })`. `void` means the callback takes none. */
export type InferContextArgsType<TPlatform extends AbstractPlatform<any, any, any, any>> =
    TPlatform extends {
        readonly [contextArgs]: infer IContextArgs;
    }
        ? IContextArgs
        : never;

export type AbstractPlatformConfig<TRoomContext extends Record<string, any> = {}> = {
    persistence?: AbstractPersistence;
    pubSub?: AbstractPubSub;
    roomContext?: TRoomContext;
};

export interface ConvertWebSocketConfig {
    room: string;
}

export abstract class AbstractPlatform<
    TWebSocket extends AbstractWebSocket<any> = AbstractWebSocket<any>,
    TInitContext extends Record<string, any> = {},
    TRoomContext extends Record<string, any> = {},
    TContextArgs = TRoomContext,
> {
    protected readonly _initContext: TInitContext | undefined;
    protected readonly _roomContext: TRoomContext | undefined;

    private _initialized: boolean = false;
    private readonly _keptAlive = new Set<Promise<unknown>>();

    /** @internal Callback arguments for `.config({ context })`. */
    declare readonly [contextArgs]: TContextArgs;

    public persistence: AbstractPersistence;
    public pubSub: AbstractPubSub;

    public abstract readonly id: string;
    public readonly _createToken?: (
        params: JWTEncodeParams<any, any> & {
            authorize: ResolvedPluvIOAuthorize;
        },
    ) => Promise<string>;
    public abstract readonly _name: string;

    constructor(config: AbstractPlatformConfig<TRoomContext> = {}) {
        const { roomContext, persistence, pubSub } = config;

        (this as any)._meta = (config as any)._meta;
        if (!!roomContext) this._roomContext = roomContext;

        this.persistence = persistence ?? new Persistence();
        this.pubSub = pubSub ?? new PubSub();
    }

    public abstract acceptWebSocket(webSocket: AbstractWebSocket): Promise<void>;

    public abstract convertWebSocket(
        webSocket: InferWebSocketSource<TWebSocket>,
        config: ConvertWebSocketConfig,
    ): AbstractWebSocket;

    public abstract getLastPing(webSocket: AbstractWebSocket): number | null;

    public abstract getSerializedState(
        webSocket: InferWebSocketSource<TWebSocket>,
    ): WebSocketSerializedState | null;

    public abstract getSessionId(webSocket: InferWebSocketSource<TWebSocket>): string | null;

    public abstract getWebSockets(): readonly InferWebSocketSource<TWebSocket>[];

    public abstract initialize(config: AbstractPlatformConfig<TRoomContext>): this;

    public abstract parseData(data: string | ArrayBuffer): Record<string, any>;

    public abstract randomUUID(): string;

    public abstract setSerializedState(
        webSocket: AbstractWebSocket,
        state: WebSocketSerializedState,
    ): WebSocketSerializedState;

    /** Arguments passed to `.config({ context })`. The hosted platform passes none. */
    public getContextArgs(roomContext: TRoomContext): [] | [TRoomContext] {
        return [roomContext];
    }

    /**
     * Retain `promise` until it settles. Cloudflare uses this to keep the isolate awake.
     * The default holds the reference and does nothing else.
     */
    public keepAlive(promise: Promise<unknown>): void {
        this._keptAlive.add(promise);
        void promise.finally(() => {
            this._keptAlive.delete(promise);
        });
    }

    /**
     * Normalize register/createToken init context before authorize runs.
     * Platforms may convert runtime-specific request types (e.g. Node `IncomingMessage`).
     */
    public normalizeInitContext(initContext: TInitContext): TInitContext {
        return initContext;
    }

    public validateConfig(config: any): void {}

    protected _initialize(): typeof this {
        if (this._initialized) {
            throw new Error(oneLine`
                Platform is already initialized. The \`platform\` factory passed to
                \`createIO().platform(...)\` must return a new platform instance each
                time it is called (e.g. \`platformNode()\`), not reuse one.
            `);
        }

        this._initialized = true;

        return this;
    }
}
