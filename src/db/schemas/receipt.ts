import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { z } from "zod";
import { reservation } from "./reservation";
import { user } from "./user";

export const receipt = sqliteTable(
    "receipt",
    {
        id: text("id").primaryKey(),
        reservationId: text("reservation_id")
            .notNull()
            .unique()
            .references(() => reservation.id),
        partnerId: text("partner_id")
            .notNull()
            .references(() => user.id),
        consumerId: text("consumer_id")
            .notNull()
            .references(() => user.id),
        orderCode: text("order_code").notNull(),
        title: text("title").notNull(),
        qty: integer("qty").notNull(),
        totalAmount: integer("total_amount").notNull(),
        issuedAt: integer("issued_at", { mode: "timestamp_ms" }).notNull(),
        createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
        deletedAt: integer("deleted_at", { mode: "timestamp_ms" }),
    },
    (t) => [
        index("receipt_partner_id_idx").on(t.partnerId),
        index("receipt_consumer_id_idx").on(t.consumerId),
    ],
);

export const receiptInsertSchema = z.object({
    id: z.string(),
    reservationId: z.string(),
    partnerId: z.string(),
    consumerId: z.string(),
    orderCode: z.string(),
    title: z.string(),
    qty: z.number().int(),
    totalAmount: z.number().int(),
    issuedAt: z.date(),
    createdAt: z.date(),
    deletedAt: z.date().nullish(),
});
