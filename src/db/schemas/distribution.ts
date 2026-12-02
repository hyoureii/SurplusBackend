import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { z } from "zod";
import { listing } from "./listing";
import { review } from "./review";
import { user } from "./user";
import type { AnySQLiteColumn } from "drizzle-orm/sqlite-core";

export const distributionStatus = z.enum([
    "open",
    "accepted",
    "pickedup",
    "delivered",
    "cancelled",
]);

export const distribution = sqliteTable(
    "distribution",
    {
        id: text("id").primaryKey(),
        listingId: text("listing_id")
            .notNull()
            .references(() => listing.id),
        partnerId: text("partner_id")
            .notNull()
            .references(() => user.id),
        recipientId: text("recipient_id")
            .notNull()
            .references(() => user.id),
        volunteerId: text("volunteer_id").references(() => user.id),
        qty: integer("qty").notNull().default(1),
        status: text("status").notNull().default("open"),
        acceptedAt: integer("accepted_at", { mode: "timestamp_ms" }),
        pickedUpAt: integer("picked_up_at", { mode: "timestamp_ms" }),
        deliveredAt: integer("delivered_at", { mode: "timestamp_ms" }),
        reviewId: text("review_id").references((): AnySQLiteColumn => review.id),
        createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
        deletedAt: integer("deleted_at", { mode: "timestamp_ms" }),
    },
    (t) => [
        index("distribution_status_idx").on(t.status),
        index("distribution_volunteer_id_idx").on(t.volunteerId),
        index("distribution_partner_id_idx").on(t.partnerId),
        index("distribution_recipient_id_idx").on(t.recipientId),
    ],
);

export const distributionInsertSchema = z.object({
    id: z.string(),
    listingId: z.string(),
    partnerId: z.string(),
    recipientId: z.string(),
    volunteerId: z.string().nullish(),
    qty: z.number().int().min(1).default(1),
    status: distributionStatus.default("open"),
    acceptedAt: z.date().nullish(),
    pickedUpAt: z.date().nullish(),
    deliveredAt: z.date().nullish(),
    reviewId: z.string().nullish(),
    createdAt: z.date(),
    deletedAt: z.date().nullish(),
});
