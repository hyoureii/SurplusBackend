import { and, count, desc, eq, isNull } from "drizzle-orm";
import { runBatch } from "@/db/db";
import type { Database } from "@/db/db";
import { auditStatement } from "@/db/queries/auditlog";
import type { AuditEntry } from "@/db/queries/auditlog";
import { listKycDocumentsByKyc } from "@/db/queries/kycdocument";
import type { Paged } from "./pagination";
import { pageParams, paginate } from "./pagination";
import { kyc, kycRequestedRole, kycStatus } from "@/db/schemas/kyc";
import type { z } from "zod";

export type Kyc = typeof kyc.$inferSelect;
export type KycRequestedRole = z.infer<typeof kycRequestedRole>;
export type KycStatus = z.infer<typeof kycStatus>;

export async function createKycApplication(
    db: Database,
    input: { userId: string; requestedRole: KycRequestedRole; now: Date },
    audit: AuditEntry,
): Promise<Kyc> {
    const id = crypto.randomUUID();
    const results = await runBatch(db, [
        db
            .insert(kyc)
            .values({
                id,
                userId: input.userId,
                requestedRole: input.requestedRole,
                status: "pending",
                createdAt: input.now,
                updatedAt: input.now,
            })
            .returning(),
        auditStatement(db, { ...audit, resourceId: id }, input.now),
    ]);
    return (results[0] as Kyc[])[0] as Kyc;
}

export async function readPendingKycByUser(db: Database, userId: string): Promise<Kyc | null> {
    const [row] = await db
        .select()
        .from(kyc)
        .where(and(eq(kyc.userId, userId), eq(kyc.status, "pending"), isNull(kyc.deletedAt)))
        .limit(1);
    return (row as Kyc | undefined) ?? null;
}

export async function readMyKycApplications(
    db: Database,
    userId: string,
    page?: number,
    limit?: number,
): Promise<Paged<Kyc>> {
    const params = pageParams(page, limit);
    const where = and(eq(kyc.userId, userId), isNull(kyc.deletedAt));
    const itemsQuery = db
        .select()
        .from(kyc)
        .where(where)
        .orderBy(desc(kyc.createdAt))
        .limit(params.limit)
        .offset(params.offset);
    const countQuery = db.select({ count: count() }).from(kyc).where(where);
    return paginate<Kyc>(db, params, itemsQuery, countQuery);
}

export async function listKycApplicationsByStatus(
    db: Database,
    status: KycStatus,
    page?: number,
    limit?: number,
): Promise<Paged<Kyc>> {
    const params = pageParams(page, limit);
    const where = and(eq(kyc.status, status), isNull(kyc.deletedAt));
    const itemsQuery = db
        .select()
        .from(kyc)
        .where(where)
        .orderBy(desc(kyc.createdAt))
        .limit(params.limit)
        .offset(params.offset);
    const countQuery = db.select({ count: count() }).from(kyc).where(where);
    return paginate<Kyc>(db, params, itemsQuery, countQuery);
}

export async function readKycById(db: Database, id: string): Promise<Kyc | null> {
    const [row] = await db
        .select()
        .from(kyc)
        .where(and(eq(kyc.id, id), isNull(kyc.deletedAt)))
        .limit(1);
    return (row as Kyc | undefined) ?? null;
}

export async function approveKycApplication(
    db: Database,
    id: string,
    reviewerId: string,
    now: Date,
    audit: AuditEntry,
): Promise<Kyc | null> {
    const results = await runBatch(db, [
        db
            .update(kyc)
            .set({ status: "approved", reviewedBy: reviewerId, reviewedAt: now, updatedAt: now })
            .where(and(eq(kyc.id, id), eq(kyc.status, "pending"), isNull(kyc.deletedAt)))
            .returning(),
        auditStatement(db, { ...audit, resourceId: id }, now),
    ]);
    return (results[0] as Kyc[])[0] ?? null;
}

export async function rejectKycApplication(
    db: Database,
    id: string,
    reason: string,
    reviewerId: string,
    now: Date,
    audit: AuditEntry,
): Promise<Kyc | null> {
    const results = await runBatch(db, [
        db
            .update(kyc)
            .set({
                status: "rejected",
                rejectionReason: reason,
                reviewedBy: reviewerId,
                reviewedAt: now,
                updatedAt: now,
            })
            .where(and(eq(kyc.id, id), eq(kyc.status, "pending"), isNull(kyc.deletedAt)))
            .returning(),
        auditStatement(db, { ...audit, resourceId: id }, now),
    ]);
    return (results[0] as Kyc[])[0] ?? null;
}

export async function hasCompleteKycDocuments(db: Database, kycId: string): Promise<boolean> {
    const application = await readKycById(db, kycId);
    if (!application) {
        return false;
    }
    const documents = await listKycDocumentsByKyc(db, kycId);
    const present = new Set(documents.map((document) => document.docType));
    const required: string[] =
        application.requestedRole === "donorPartner"
            ? ["holderId", "businessLegality"]
            : ["holderId"];
    return required.every((docType) => present.has(docType));
}
