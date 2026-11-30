import { and, count, desc, eq } from "drizzle-orm";
import type { Database } from "@/db/db";
import type { Paged } from "./pagination";
import { pageParams, paginate } from "./pagination";
import { auditlog, auditlogInsertSchema } from "@/db/schemas/auditlog";
import type { z } from "zod";

export type AuditLog = typeof auditlog.$inferSelect;
export type AuditLogInsertValues = z.infer<typeof auditlogInsertSchema>;

export type AuditLogFilters = {
    actorId?: string;
    action?: string;
    resource?: string;
};

export async function createAuditLogEntry(
    db: Database,
    values: AuditLogInsertValues,
): Promise<AuditLog> {
    const [row] = await db.insert(auditlog).values(values).returning();
    return row as AuditLog;
}

export async function readAuditLogs(
    db: Database,
    filters: AuditLogFilters = {},
    page?: number,
    limit?: number,
): Promise<Paged<AuditLog>> {
    const params = pageParams(page, limit);
    const conditions = [];
    if (filters.actorId) {
        conditions.push(eq(auditlog.actorId, filters.actorId));
    }
    if (filters.action) {
        conditions.push(eq(auditlog.action, filters.action));
    }
    if (filters.resource) {
        conditions.push(eq(auditlog.resource, filters.resource));
    }
    const where = conditions.length > 0 ? and(...conditions) : undefined;
    const itemsQuery = db
        .select()
        .from(auditlog)
        .where(where)
        .orderBy(desc(auditlog.createdAt))
        .limit(params.limit)
        .offset(params.offset);
    const countQuery = db.select({ count: count() }).from(auditlog).where(where);
    return paginate<AuditLog>(db, params, itemsQuery, countQuery);
}
