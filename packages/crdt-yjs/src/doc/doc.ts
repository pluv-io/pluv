import { schema } from "../schema/ySchema";
import { YjsSchema } from "./YjsSchema";

export const doc = (_value?: any): YjsSchema => {
    return schema({});
};
