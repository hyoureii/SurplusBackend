import { integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import { z } from "zod";
import { user } from "./user";

export const favorite = sqliteTable(
    "favorite",
    {
        id: text("id").primaryKey(),
        userId: text("user_id")
            .notNull()
            .references(() => user.id),
        partnerId: text("partner_id")
            .notNull()
            .references(() => user.id),
        createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
        deletedAt: integer("deleted_at", { mode: "timestamp_ms" }),
    },
    (t) => [uniqueIndex("favorite_user_id_partner_id_unique").on(t.userId, t.partnerId)],
);

export const favoriteInsertSchema = z.object({
    id: z.string(),
    userId: z.string(),
    partnerId: z.string(),
    createdAt: z.date(),
    deletedAt: z.date().nullish(),
});
