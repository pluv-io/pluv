import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const room = sqliteTable("room", {
    id: integer("id").primaryKey({ autoIncrement: true }),
    name: text("name").notNull().unique(),
    storage: text("storage"),
});
