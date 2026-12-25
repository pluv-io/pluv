import { pgTable, serial, text } from "drizzle-orm/pg-core";

export const room = pgTable("room", {
    id: serial("id").primaryKey(),
    name: text("name").notNull().unique(),
    storage: text("storage"),
});
