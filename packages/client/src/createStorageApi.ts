import type { StorageApi, StorageFieldApi } from "@pluv/types";

type CreateStorageApiParams<
    TJson extends Record<string, any>,
    TStorage extends Record<string, any>,
> = {
    getData: () => TJson | null;
    getFieldData: <TKey extends keyof TJson>(key: TKey) => TJson[TKey] | null;
    getRawField: <TKey extends keyof TStorage>(key: TKey) => TStorage[TKey] | null;
    subscribeField: <TKey extends keyof TJson>(
        key: TKey,
        callback: (value: TJson[TKey]) => void,
    ) => () => void;
    subscribeRoot: (callback: (value: TJson) => void) => () => void;
};

export const createStorageApi = <
    TJson extends Record<string, any>,
    TStorage extends Record<string, any>,
>(
    params: CreateStorageApiParams<TJson, TStorage>,
): StorageApi<TJson, TStorage> => {
    const fields = new Map<string, StorageFieldApi<unknown, unknown>>();
    const root = {
        getData: params.getData,
        subscribe: params.subscribeRoot,
    };

    return new Proxy(root, {
        get(target, prop, receiver) {
            if (typeof prop !== "string" || prop in target) {
                return Reflect.get(target, prop, receiver);
            }

            const cached = fields.get(prop);

            if (cached) return cached;

            const field = {
                getData: () => params.getFieldData(prop as keyof TJson),
                getRawField: () => params.getRawField(prop as keyof TStorage),
                subscribe: (callback: (value: TJson[keyof TJson]) => void) => {
                    return params.subscribeField(prop as keyof TJson, callback);
                },
            };

            fields.set(prop, field as StorageFieldApi<unknown, unknown>);

            return field;
        },
    }) as StorageApi<TJson, TStorage>;
};
