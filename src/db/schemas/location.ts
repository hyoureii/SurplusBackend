import { integer, real, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { user } from "./user";

export const location = sqliteTable(
    "location",
    {
        id: text("id").primaryKey(),
        userId: text("user_id")
            .notNull()
            .references(() => user.id),
        label: text("label"),
        address: text("address").notNull(),
        lat: real("lat").notNull(),
        lng: real("lng").notNull(),
        createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
        deletedAt: integer("deleted_at", { mode: "timestamp_ms" }),
    },
    (t) => [
        uniqueIndex("location_user_id_unique")
            .on(t.userId)
            .where(sql`${t.deletedAt} IS NULL`),
    ],
);

export const locationInsertSchema = z.object({
    id: z.string(),
    userId: z.string(),
    label: z.string().nullish(),
    address: z.string(),
    lat: z.number(),
    lng: z.number(),
    createdAt: z.date(),
    deletedAt: z.date().nullish(),
});
