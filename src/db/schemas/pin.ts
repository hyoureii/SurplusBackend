import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { z } from "zod";
import { reservation } from "./reservation";

export const PIN_MAX_ATTEMPTS = 5;

export const pin = sqliteTable("pin", {
    id: text("id").primaryKey(),
    reservationId: text("reservation_id")
        .notNull()
        .unique()
        .references(() => reservation.id),
    pinHash: text("pin_hash").notNull(),
    locked: integer("locked", { mode: "boolean" }).notNull().default(false),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    deletedAt: integer("deleted_at", { mode: "timestamp_ms" }),
});

export const pinInsertSchema = z.object({
    id: z.string(),
    reservationId: z.string(),
    pinHash: z.string(),
    locked: z.boolean().default(false),
    createdAt: z.date(),
    deletedAt: z.date().nullish(),
});
