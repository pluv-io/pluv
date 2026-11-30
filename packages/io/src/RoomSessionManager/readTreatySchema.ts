import type { TreatyLike, TreatyProcedureInputJson } from "@pluv/types";

export type TreatyDomainSchema = {
    schema: unknown;
    procedures: Record<string, TreatyProcedureInputJson>;
};

export type TreatySchemaJson = {
    user: unknown;
    presence: TreatyDomainSchema | null;
    storage: TreatyDomainSchema | null;
};

export const readTreatySchema = (treaty: TreatyLike): TreatySchemaJson => {
    const procedures = treaty.toProcedureSchemas();

    return {
        user: treaty.toUserOutputJsonSchema(),
        presence: treaty.presence
            ? { schema: treaty.toPresenceOutputJsonSchema(), procedures: procedures.presence }
            : null,
        storage: treaty.storage
            ? { schema: treaty.toStorageSchemaAst(), procedures: procedures.storage }
            : null,
    };
};
