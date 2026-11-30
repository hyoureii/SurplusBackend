import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { z } from "zod";
import { kyc } from "./kyc";

export const KYC_DOCUMENT_URL_TTL_SECONDS = 900;

export const kycDocumentType = z.enum(["holderId", "businessLegality"]);

export const kycdocument = sqliteTable(
    "kycdocument",
    {
        id: text("id").primaryKey(),
        kycId: text("kyc_id")
            .notNull()
            .references(() => kyc.id),
        docType: text("doc_type").notNull(),
        r2Key: text("r2_key").notNull(),
        mimeType: text("mime_type").notNull(),
        sizeBytes: integer("size_bytes").notNull(),
        createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
        deletedAt: integer("deleted_at", { mode: "timestamp_ms" }),
    },
    (t) => [index("kycdocument_kyc_id_idx").on(t.kycId)],
);

export const kycdocumentInsertSchema = z.object({
    id: z.string(),
    kycId: z.string(),
    docType: kycDocumentType,
    r2Key: z.string(),
    mimeType: z.string(),
    sizeBytes: z.number().int(),
    createdAt: z.date(),
    deletedAt: z.date().nullish(),
});
