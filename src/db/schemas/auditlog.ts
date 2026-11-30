import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { z } from "zod";
import { user } from "./user";

export const auditlog = sqliteTable(
    "auditlog",
    {
        id: text("id").primaryKey(),
        actorId: text("actor_id")
            .notNull()
            .references(() => user.id),
        action: text("action").notNull(),
        resource: text("resource").notNull(),
        resourceId: text("resource_id"),
        metadata: text("metadata"),
        createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    },
    (t) => [
        index("auditlog_created_at_idx").on(t.createdAt),
        index("auditlog_actor_id_idx").on(t.actorId),
    ],
);

export const auditlogInsertSchema = z.object({
    id: z.string(),
    actorId: z.string(),
    action: z.string(),
    resource: z.string(),
    resourceId: z.string().nullish(),
    metadata: z.string().nullish(),
    createdAt: z.date(),
});
