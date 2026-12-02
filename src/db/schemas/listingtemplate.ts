import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { z } from "zod";
import {
    listingAllergen,
    listingCategory,
    listingChannel,
    listingHalal,
    listingPromoFormat,
} from "./listing";
import { user } from "./user";

export const listingtemplate = sqliteTable(
    "listingtemplate",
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
        halal: text("halal").notNull(),
        category: text("category").notNull(),
        allergens: text("allergens").notNull(),
        hygienist: integer("hygienist", { mode: "boolean" }).notNull(),
        note: text("note"),
        imageKey: text("image_key").notNull(),
        createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
        updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
        deletedAt: integer("deleted_at", { mode: "timestamp_ms" }),
    },
    (t) => [index("listingtemplate_partner_id_created_at_idx").on(t.partnerId, t.createdAt)],
);

export const listingtemplateInsertSchema = z.object({
    id: z.string(),
    partnerId: z.string(),
    name: z.string(),
    title: z.string(),
    description: z.string(),
    channel: listingChannel,
    promoFormat: listingPromoFormat.nullish(),
    originalPrice: z.number().int().nullish(),
    discountedPrice: z.number().int().nullish(),
    halal: listingHalal,
    category: listingCategory,
    allergens: z.array(listingAllergen).transform((allergens) => JSON.stringify(allergens)),
    hygienist: z.boolean(),
    note: z.string().nullish(),
    imageKey: z.string(),
    createdAt: z.date(),
    updatedAt: z.date(),
    deletedAt: z.date().nullish(),
});
