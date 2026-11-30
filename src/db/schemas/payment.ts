import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { z } from "zod";
import { reservation } from "./reservation";

export const paymentStatus = z.enum(["pending", "completed", "expired", "canceled"]);

export const payment = sqliteTable("payment", {
    id: text("id").primaryKey(),
    reservationId: text("reservation_id")
        .notNull()
        .unique()
        .references(() => reservation.id),
    xenditSessionId: text("xendit_session_id").notNull().unique(),
    grossAmount: integer("gross_amount").notNull(),
    status: text("status").notNull().default("pending"),
    xenditPaymentId: text("xendit_payment_id"),
    rawPayload: text("raw_payload"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
    deletedAt: integer("deleted_at", { mode: "timestamp_ms" }),
});

export const paymentInsertSchema = z.object({
    id: z.string(),
    reservationId: z.string(),
    xenditSessionId: z.string(),
    grossAmount: z.number().int(),
    status: paymentStatus.default("pending"),
    xenditPaymentId: z.string().nullish(),
    rawPayload: z.string().nullish(),
    createdAt: z.date(),
    updatedAt: z.date(),
    deletedAt: z.date().nullish(),
});
