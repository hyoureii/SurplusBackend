import { sql } from "drizzle-orm";
import { check, index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { z } from "zod";
import { distribution } from "./distribution";
import { listing } from "./listing";
import { reservation } from "./reservation";
import { user } from "./user";

export const review = sqliteTable(
    "review",
    {
        id: text("id").primaryKey(),
        reservationId: text("reservation_id")
            .unique()
            .references(() => reservation.id),
        distributionId: text("distribution_id")
            .unique()
            .references(() => distribution.id),
        listingId: text("listing_id")
            .notNull()
            .references(() => listing.id),
        partnerId: text("partner_id")
            .notNull()
            .references(() => user.id),
        authorId: text("author_id")
            .notNull()
            .references(() => user.id),
        rating: integer("rating").notNull(),
        comment: text("comment"),
        createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
        deletedAt: integer("deleted_at", { mode: "timestamp_ms" }),
    },
    (t) => [
        check(
            "review_target_check",
            sql`(${t.reservationId} IS NOT NULL) + (${t.distributionId} IS NOT NULL) = 1`,
        ),
        index("review_listing_id_created_at_idx").on(t.listingId, t.createdAt),
        index("review_partner_id_created_at_idx").on(t.partnerId, t.createdAt),
        index("review_author_id_created_at_idx").on(t.authorId, t.createdAt),
    ],
);

export const reviewInsertSchema = z.object({
    id: z.string(),
    reservationId: z.string().nullish(),
    distributionId: z.string().nullish(),
    listingId: z.string(),
    partnerId: z.string(),
    authorId: z.string(),
    rating: z.number().int().min(1).max(5),
    comment: z.string().nullish(),
    createdAt: z.date(),
    deletedAt: z.date().nullish(),
});
