import { integer, real, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { z } from "zod";

export const user = sqliteTable("user", {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    email: text("email").notNull().unique(),
    emailVerified: integer("email_verified", { mode: "boolean" }).notNull(),
    image: text("image"),
    role: text("role"),
    lastKnownLat: real("last_known_lat"),
    lastKnownLng: real("last_known_lng"),
    lastKnownAt: integer("last_known_at", { mode: "timestamp_ms" }),
    halalCertNumber: text("halal_cert_number"),
    banned: integer("banned", { mode: "boolean" }).notNull().default(false),
    banReason: text("ban_reason"),
    banExpires: integer("ban_expires", { mode: "timestamp_ms" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
    deletedAt: integer("deleted_at", { mode: "timestamp_ms" }),
});

export const userInsertSchema = z.object({
    id: z.string(),
    name: z.string(),
    email: z.email(),
    emailVerified: z.boolean(),
    image: z.string().nullish(),
    role: z.string().nullish(),
    lastKnownLat: z.number().nullish(),
    lastKnownLng: z.number().nullish(),
    lastKnownAt: z.date().nullish(),
    halalCertNumber: z.string().nullish(),
    banned: z.boolean().default(false),
    banReason: z.string().nullish(),
    banExpires: z.date().nullish(),
    createdAt: z.date(),
    updatedAt: z.date(),
    deletedAt: z.date().nullish(),
});
