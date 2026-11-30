import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { z } from "zod";

export const orderSequenceScope = z.enum(["discount", "donation"]);

export const ordersequence = sqliteTable("ordersequence", {
    scope: text("scope").primaryKey(),
    nextNumber: integer("next_number").notNull().default(1),
});

export const ordersequenceInsertSchema = z.object({
    scope: orderSequenceScope,
    nextNumber: z.number().int().default(1),
});
