import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { z } from "zod";
import { listing } from "./listing";
import { location } from "./location";
import { payment } from "./payment";
import { pin } from "./pin";
import { receipt } from "./receipt";
import { review } from "./review";
import { user } from "./user";
import type { AnySQLiteColumn } from "drizzle-orm/sqlite-core";

export const reservationStatus = z.enum([
    "pending",
    "confirmed",
    "completed",
    "cancelled",
    "expired",
]);

export const reservation = sqliteTable(
    "reservation",
    {
        id: text("id").primaryKey(),
        orderCode: text("order_code").notNull().unique(),
        listingId: text("listing_id")
            .notNull()
            .references(() => listing.id),
        partnerId: text("partner_id")
            .notNull()
            .references(() => user.id),
        consumerId: text("consumer_id")
            .notNull()
            .references(() => user.id),
        qty: integer("qty").notNull(),
        totalPrice: integer("total_price").notNull(),
        pickupBy: integer("pickup_by", { mode: "timestamp_ms" }).notNull(),
        locationId: text("location_id")
            .notNull()
            .references(() => location.id),
        status: text("status").notNull().default("pending"),
        cancelledById: text("cancelled_by_id").references(() => user.id),
        paymentId: text("payment_id").references((): AnySQLiteColumn => payment.id),
        pinId: text("pin_id").references((): AnySQLiteColumn => pin.id),
        receiptId: text("receipt_id").references((): AnySQLiteColumn => receipt.id),
        reviewId: text("review_id").references((): AnySQLiteColumn => review.id),
        pinAttempts: integer("pin_attempts").notNull().default(0),
        createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
        updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
        deletedAt: integer("deleted_at", { mode: "timestamp_ms" }),
    },
    (t) => [
        index("reservation_consumer_id_status_idx").on(t.consumerId, t.status),
        index("reservation_partner_id_status_idx").on(t.partnerId, t.status),
        index("reservation_listing_id_idx").on(t.listingId),
    ],
);

export const reservationInsertSchema = z.object({
    id: z.string(),
    orderCode: z.string(),
    listingId: z.string(),
    partnerId: z.string(),
    consumerId: z.string(),
    qty: z.number().int(),
    totalPrice: z.number().int(),
    pickupBy: z.date(),
    locationId: z.string(),
    status: reservationStatus.default("pending"),
    cancelledById: z.string().nullish(),
    paymentId: z.string().nullish(),
    pinId: z.string().nullish(),
    receiptId: z.string().nullish(),
    reviewId: z.string().nullish(),
    pinAttempts: z.number().int().default(0),
    createdAt: z.date(),
    updatedAt: z.date(),
    deletedAt: z.date().nullish(),
});
