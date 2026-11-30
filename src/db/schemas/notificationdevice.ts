import { integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import { z } from "zod";
import { user } from "./user";

export const notificationDevicePlatform = z.enum(["android", "ios"]);

export const notificationdevice = sqliteTable(
    "notificationdevice",
    {
        id: text("id").primaryKey(),
        userId: text("user_id")
            .notNull()
            .references(() => user.id),
        token: text("token").notNull(),
        platform: text("platform").notNull(),
        createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
        deletedAt: integer("deleted_at", { mode: "timestamp_ms" }),
    },
    (t) => [uniqueIndex("notificationdevice_user_id_token_unique").on(t.userId, t.token)],
);

export const notificationdeviceInsertSchema = z.object({
    id: z.string(),
    userId: z.string(),
    token: z.string(),
    platform: notificationDevicePlatform,
    createdAt: z.date(),
    deletedAt: z.date().nullish(),
});
