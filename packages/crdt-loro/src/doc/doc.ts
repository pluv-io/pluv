import { schema } from "../schema/lSchema";
import { LoroSchema } from "./LoroSchema";

export const doc = (_value?: any): LoroSchema => {
    return schema({});
};
