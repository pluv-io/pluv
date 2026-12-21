import { CrdtSchemaError } from "./error";
import { isCrdtKind, isJsonKind, type CrdtSchemaKind, type JsonSchemaKind } from "./kinds";
import type { AnySchemaNode } from "./node";
import { isJsonSchema, isOptionalNode, unwrapOptional } from "./node";

type ValidatableKind = JsonSchemaKind | CrdtSchemaKind;

const isPlainObject = (value: unknown): value is Record<string, unknown> => {
    return typeof value === "object" && value !== null && !Array.isArray(value);
};

const isValidatableKind = (kind: string): kind is ValidatableKind => {
    return isJsonKind(kind) || isCrdtKind(kind);
};

const assertExhaustive = (value: never): never => {
    throw new CrdtSchemaError(`Unhandled schema kind "${String(value)}"`);
};

const hasExtraKeys = (
    value: Record<string, unknown>,
    shape: Record<string, AnySchemaNode>,
): boolean => {
    return Object.keys(value).some((key) => !(key in shape));
};

export const flattenObjectShape = (node: AnySchemaNode): Record<string, AnySchemaNode> => {
    if (node.kind === "object") {
        return (node as AnySchemaNode & { shape: Record<string, AnySchemaNode> }).shape;
    }

    if (node.kind === "$intersection") {
        const options = (node as AnySchemaNode & { options: readonly AnySchemaNode[] }).options;

        return options.reduce<Record<string, AnySchemaNode>>((acc, option) => {
            const shape = flattenObjectShape(option);
            Object.entries(shape).forEach(([key, field]) => {
                acc[key] = field;
            });
            return acc;
        }, {});
    }

    throw new CrdtSchemaError(`Expected an object schema, received "${node.kind}"`);
};

const matchesLiteralOrEnum = (node: AnySchemaNode, value: unknown): boolean => {
    if (node.kind === "literal") {
        return (node as AnySchemaNode & { value: unknown }).value === value;
    }

    if (node.kind === "enum") {
        const values = (node as AnySchemaNode & { values: readonly unknown[] }).values;
        return values.includes(value);
    }

    return false;
};

const validateArray = (node: AnySchemaNode, value: unknown): boolean => {
    if (!Array.isArray(value)) return false;

    const item = (node as AnySchemaNode & { item: AnySchemaNode }).item;
    return value.every((entry) => validateJson(item, entry));
};

const validateObject = (node: AnySchemaNode, value: unknown): boolean => {
    if (!isPlainObject(value)) return false;

    const shape = (node as AnySchemaNode & { shape: Record<string, AnySchemaNode> }).shape;
    if (hasExtraKeys(value, shape)) return false;

    return Object.entries(shape).every(([key, field]) => {
        if (!(key in value)) return isOptionalNode(field);
        return validateJson(field, value[key]);
    });
};

const validateRecord = (node: AnySchemaNode, value: unknown): boolean => {
    if (!isJsonSchema(node) || !isPlainObject(value)) return false;

    const field = (node as AnySchemaNode & { value: AnySchemaNode }).value;
    return Object.values(value).every((entry) => validateJson(field, entry));
};

const validateUnion = (node: AnySchemaNode, value: unknown): boolean => {
    const options = (node as AnySchemaNode & { options: readonly AnySchemaNode[] }).options;
    return options.some((option) => validateJson(option, value));
};

const validateIntersection = (node: AnySchemaNode, value: unknown): boolean => {
    try {
        const shape = flattenObjectShape(node);
        return validateJson({ ...node, kind: "object", shape } as AnySchemaNode, value);
    } catch {
        return false;
    }
};

const validateDiscriminatedUnion = (node: AnySchemaNode, value: unknown): boolean => {
    if (!isPlainObject(value)) return false;

    const discriminator = (node as AnySchemaNode & { discriminator: string }).discriminator;
    const options = (node as AnySchemaNode & { options: readonly AnySchemaNode[] }).options;
    const tag = value[discriminator];
    const option = options.find((branch) => {
        const field = flattenObjectShape(branch)[discriminator];
        return field ? matchesLiteralOrEnum(unwrapOptional(field), tag) : false;
    });

    return option ? validateJson(option, value) : false;
};

const getLoroMapDictionaryField = (node: AnySchemaNode): AnySchemaNode | null => {
    const dictionary = (node as AnySchemaNode & { value?: AnySchemaNode }).value;
    if (!dictionary || dictionary.kind !== "record") return null;

    return (dictionary as AnySchemaNode & { value: AnySchemaNode }).value;
};

const validateClosedLoroMap = (
    shape: Record<string, AnySchemaNode>,
    value: Record<string, unknown>,
): boolean => {
    if (hasExtraKeys(value, shape)) return false;

    return Object.entries(shape).every(([key, field]) => {
        if (!(key in value)) return false;
        return validateJson(field, value[key]);
    });
};

const validateLoroMap = (node: AnySchemaNode, value: unknown): boolean => {
    if (!isPlainObject(value)) return false;

    const shape = (node as AnySchemaNode & { shape?: Record<string, AnySchemaNode> }).shape;
    if (shape) return validateClosedLoroMap(shape, value);

    const field = getLoroMapDictionaryField(node);
    if (!field) return false;

    return Object.values(value).every((entry) => validateJson(field, entry));
};

export const validateJson = (node: AnySchemaNode, value: unknown): boolean => {
    const current = unwrapOptional(node);

    if (!isValidatableKind(current.kind)) return false;

    switch (current.kind) {
        case "string":
            return typeof value === "string";
        case "number":
            return typeof value === "number" && Number.isFinite(value);
        case "boolean":
            return typeof value === "boolean";
        case "null":
            return value === null;
        case "literal":
            return (current as AnySchemaNode & { value: unknown }).value === value;
        case "enum":
            return (current as AnySchemaNode & { values: readonly unknown[] }).values.includes(
                value,
            );
        case "array":
            return validateArray(current, value);
        case "object":
            return validateObject(current, value);
        case "record":
            return validateRecord(current, value);
        case "$union":
            return validateUnion(current, value);
        case "$intersection":
            return validateIntersection(current, value);
        case "$discriminatedUnion":
            return validateDiscriminatedUnion(current, value);
        case "$optional":
            return false;
        case "yText":
        case "loroText":
            return typeof value === "string";
        case "loroCounter":
            return typeof value === "number" && Number.isFinite(value);
        case "yArray":
        case "loroList":
        case "loroMovableList":
            return Array.isArray(value);
        case "yMap":
            return isPlainObject(value);
        case "loroMap":
            return validateLoroMap(current, value);
        case "yXmlText":
        case "yXmlElement":
        case "yXmlFragment":
        case "loroTree":
            return false;
        default:
            return assertExhaustive(current.kind);
    }
};

export const assertJsonValue = (node: AnySchemaNode, value: unknown, context: string): void => {
    if (validateJson(node, value)) return;

    throw new CrdtSchemaError(`${context} does not match schema kind "${node.kind}"`);
};

export const pickUnionOption = (node: AnySchemaNode, value: unknown): AnySchemaNode | null => {
    if (node.kind === "$union") {
        const options = (node as AnySchemaNode & { options: readonly AnySchemaNode[] }).options;
        return options.find((option) => canHydrate(option, value)) ?? null;
    }

    if (node.kind === "$discriminatedUnion") {
        if (!isPlainObject(value)) return null;
        const discriminator = (node as AnySchemaNode & { discriminator: string }).discriminator;
        const options = (node as AnySchemaNode & { options: readonly AnySchemaNode[] }).options;
        const tag = value[discriminator];

        return (
            options.find((branch) => {
                const field = flattenObjectShape(branch)[discriminator];
                return field ? matchesLiteralOrEnum(unwrapOptional(field), tag) : false;
            }) ?? null
        );
    }

    return node;
};

export const canHydrate = (node: AnySchemaNode, value: unknown): boolean => {
    const current = unwrapOptional(node);

    if (current.kind === "$union" || current.kind === "$discriminatedUnion") {
        return pickUnionOption(current, value) !== null;
    }

    return validateJson(current, value);
};
