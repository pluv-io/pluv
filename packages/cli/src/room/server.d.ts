declare module "server.js" {
    import type { IORoom, IOStorageEditsEvent } from "@pluv/io";
    import type { PluvRoomContext } from "@pluv/platform";

    const ioServer: {
        createRoom: (room: string, context: PluvRoomContext) => IORoom<any>;
        createToken: (params: {
            room: string;
            user: { id: string; name: string };
        }) => Promise<string>;
        storageEdits: {
            subscribe: (
                listener: (event: IOStorageEditsEvent) => void | Promise<void>,
            ) => () => void;
        };
    };

    export default ioServer;
}
