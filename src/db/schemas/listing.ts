import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { z } from "zod";
import { user } from "./user";

export const listingChannel = z.enum(["discount", "donation"]);
export const listingPromoFormat = z.enum(["flashsale", "surprisebag"]);
export const listingStatus = z.enum(["active", "soldout", "expired", "closed"]);
export const listingHalal = z.enum(["certified", "friendly", "nonhalal"]);
export const listingCategory = z.enum(["prepared", "raw", "bakery", "beverages"]);
export const listingAllergen = z.enum(["peanut", "dairy", "seafood", "egg", "gluten", "soy"]);

export const listing = sqliteTable(
    "listing",
    {
        id: text("id").primaryKey(),
        partnerId: text("partner_id")
            .notNull()
            .references(() => user.id),
        name: text("name").notNull(),
        title: text("title").notNull(),
        description: text("description").notNull(),
        channel: text("channel").notNull(),
        promoFormat: text("promo_format"),
        originalPrice: integer("original_price"),
        discountedPrice: integer("discounted_price"),
        remainingQty: integer("remaining_qty").notNull(),
        safeUntil: integer("safe_until", { mode: "timestamp_ms" }).notNull(),
        status: text("status").notNull().default("active"),
        halal: text("halal").notNull(),
        category: text("category").notNull(),
        allergens: text("allergens").notNull(),
        hygienist: integer("hygienist", { mode: "boolean" }).notNull(),
        note: text("note"),
        imageKey: text("image_key").notNull(),
        convertedAt: integer("converted_at", { mode: "timestamp_ms" }),
        ratingSum: integer("rating_sum").notNull().default(0),
        reviewCount: integer("review_count").notNull().default(0),
        createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
        updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
        deletedAt: integer("deleted_at", { mode: "timestamp_ms" }),
    },
    (t) => [
        index("listing_status_channel_category_idx").on(t.status, t.channel, t.category),
        index("listing_partner_id_idx").on(t.partnerId),
    ],
);

export const listingInsertSchema = z.object({
    id: z.string(),
    partnerId: z.string(),
    name: z.string(),
    title: z.string(),
    description: z.string(),
    channel: listingChannel,
    promoFormat: listingPromoFormat.nullish(),
    originalPrice: z.number().int().nullish(),
    discountedPrice: z.number().int().nullish(),
    remainingQty: z.number().int(),
    safeUntil: z.date(),
    status: listingStatus.default("active"),
    halal: listingHalal,
    category: listingCategory,
    allergens: z.array(listingAllergen).transform((allergens) => JSON.stringify(allergens)),
    hygienist: z.boolean(),
    note: z.string().nullish(),
    imageKey: z.string(),
    convertedAt: z.date().nullish(),
    ratingSum: z.number().int().default(0),
    reviewCount: z.number().int().default(0),
    createdAt: z.date(),
    updatedAt: z.date(),
    deletedAt: z.date().nullish(),
});
