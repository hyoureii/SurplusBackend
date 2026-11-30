import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { z } from "zod";
import { user } from "./user";

export const kycRequestedRole = z.enum(["donorPartner", "verifiedRecipient", "volunteer"]);
export const kycStatus = z.enum(["pending", "approved", "rejected"]);

export const kyc = sqliteTable(
    "kyc",
    {
        id: text("id").primaryKey(),
        userId: text("user_id")
            .notNull()
            .references(() => user.id),
        requestedRole: text("requested_role").notNull(),
        status: text("status").notNull().default("pending"),
        rejectionReason: text("rejection_reason"),
        reviewedAt: integer("reviewed_at", { mode: "timestamp_ms" }),
        reviewedBy: text("reviewed_by").references(() => user.id),
        createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
        updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
        deletedAt: integer("deleted_at", { mode: "timestamp_ms" }),
    },
    (t) => [index("kyc_user_id_idx").on(t.userId), index("kyc_status_idx").on(t.status)],
);

export const kycInsertSchema = z.object({
    id: z.string(),
    userId: z.string(),
    requestedRole: kycRequestedRole,
    status: kycStatus.default("pending"),
    rejectionReason: z.string().nullish(),
    reviewedAt: z.date().nullish(),
    reviewedBy: z.string().nullish(),
    createdAt: z.date(),
    updatedAt: z.date(),
    deletedAt: z.date().nullish(),
});
