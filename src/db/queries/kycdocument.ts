import { and, asc, eq, isNull } from "drizzle-orm";
import { runBatch } from "@/db/db";
import type { Database } from "@/db/db";
import { auditStatement } from "@/db/queries/auditlog";
import type { AuditEntry } from "@/db/queries/auditlog";
import { kycdocument, kycDocumentType, kycdocumentInsertSchema } from "@/db/schemas/kycdocument";
import type { z } from "zod";

export type KycDocument = typeof kycdocument.$inferSelect;
export type KycDocumentType = z.infer<typeof kycDocumentType>;
export type KycDocumentInsertValues = z.infer<typeof kycdocumentInsertSchema>;

export async function createKycDocument(
    db: Database,
    values: KycDocumentInsertValues,
    audit: AuditEntry,
): Promise<KycDocument> {
    const results = await runBatch(db, [
        db.insert(kycdocument).values(values).returning(),
        auditStatement(db, { ...audit, resourceId: values.id }, values.createdAt),
    ]);
    return (results[0] as KycDocument[])[0] as KycDocument;
}

export async function listKycDocumentsByKyc(db: Database, kycId: string): Promise<KycDocument[]> {
    return (await db
        .select()
        .from(kycdocument)
        .where(and(eq(kycdocument.kycId, kycId), isNull(kycdocument.deletedAt)))
        .orderBy(asc(kycdocument.createdAt))) as KycDocument[];
}

export async function readKycDocumentById(db: Database, id: string): Promise<KycDocument | null> {
    const [row] = await db
        .select()
        .from(kycdocument)
        .where(and(eq(kycdocument.id, id), isNull(kycdocument.deletedAt)))
        .limit(1);
    return (row as KycDocument | undefined) ?? null;
}
