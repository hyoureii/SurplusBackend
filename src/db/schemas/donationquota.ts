import { integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import { z } from "zod";
import { user } from "./user";

export const DAILY_DONATION_QUOTA = 30;

export const donationquota = sqliteTable(
    "donationquota",
    {
        id: text("id").primaryKey(),
        userId: text("user_id")
            .notNull()
            .references(() => user.id),
        day: text("day").notNull(),
        used: integer("used").notNull().default(0),
        createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
        updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
        deletedAt: integer("deleted_at", { mode: "timestamp_ms" }),
    },
    (t) => [uniqueIndex("donationquota_user_id_day_unique").on(t.userId, t.day)],
);

export const donationquotaInsertSchema = z.object({
    id: z.string(),
    userId: z.string(),
    day: z.string(),
    used: z.number().int().default(0),
    createdAt: z.date(),
    updatedAt: z.date(),
    deletedAt: z.date().nullish(),
});
