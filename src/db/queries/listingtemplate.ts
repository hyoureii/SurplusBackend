import { and, count, desc, eq, isNull } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import type { z } from "zod";
import { runBatch } from "@/db/db";
import type { Database } from "@/db/db";
import { auditStatement } from "@/db/queries/auditlog";
import type { AuditEntry } from "@/db/queries/auditlog";
import type { Paged, PageParams } from "./pagination";
import { pageParams, paginate } from "./pagination";
import { listingChannel } from "@/db/schemas/listing";
import { listingtemplate, listingtemplateInsertSchema } from "@/db/schemas/listingtemplate";

export type Listingtemplate = typeof listingtemplate.$inferSelect;
export type ListingtemplateInsertValues = z.infer<typeof listingtemplateInsertSchema>;
export type TemplateChannel = z.infer<typeof listingChannel>;

export type ListingtemplateUpdateValues = Partial<{
    name: string;
    title: string;
    description: string;
    promoFormat: string | null;
    originalPrice: number | null;
    discountedPrice: number | null;
    halal: string;
    category: string;
    allergens: string;
    hygienist: boolean;
    note: string | null;
    imageKey: string;
}>;

export async function listMyTemplates(
    db: Database,
    partnerId: string,
    filters: { channel?: TemplateChannel } = {},
    page?: number,
    limit?: number,
): Promise<Paged<Listingtemplate>> {
    const params: PageParams = pageParams(page, limit);
    const conditions: SQL[] = [
        eq(listingtemplate.partnerId, partnerId),
        isNull(listingtemplate.deletedAt),
    ];
    if (filters.channel) {
        conditions.push(eq(listingtemplate.channel, filters.channel));
    }
    const where = and(...conditions)!;
    const itemsQuery = db
        .select()
        .from(listingtemplate)
        .where(where)
        .orderBy(desc(listingtemplate.createdAt))
        .limit(params.limit)
        .offset(params.offset);
    const countQuery = db.select({ count: count() }).from(listingtemplate).where(where);
    return paginate<Listingtemplate>(db, params, itemsQuery, countQuery);
}

export async function readTemplateById(db: Database, id: string): Promise<Listingtemplate | null> {
    const [row] = await db
        .select()
        .from(listingtemplate)
        .where(and(eq(listingtemplate.id, id), isNull(listingtemplate.deletedAt)))
        .limit(1);
    return (row as Listingtemplate | undefined) ?? null;
}

export async function createTemplate(
    db: Database,
    values: ListingtemplateInsertValues,
    audit: AuditEntry,
): Promise<Listingtemplate> {
    const results = await runBatch(db, [
        db.insert(listingtemplate).values(values).returning(),
        auditStatement(db, { ...audit, resourceId: values.id }, values.createdAt),
    ]);
    return (results[0] as Listingtemplate[])[0] as Listingtemplate;
}

export async function updateTemplate(
    db: Database,
    id: string,
    values: ListingtemplateUpdateValues,
    now: Date,
    audit: AuditEntry,
): Promise<Listingtemplate | null> {
    const results = await runBatch(db, [
        db
            .update(listingtemplate)
            .set({ ...values, updatedAt: now })
            .where(and(eq(listingtemplate.id, id), isNull(listingtemplate.deletedAt)))
            .returning(),
        auditStatement(db, { ...audit, resourceId: id }, now),
    ]);
    return (results[0] as Listingtemplate[])[0] ?? null;
}

export async function deleteMyTemplate(
    db: Database,
    id: string,
    now: Date,
    audit: AuditEntry,
): Promise<Listingtemplate | null> {
    const results = await runBatch(db, [
        db
            .update(listingtemplate)
            .set({ deletedAt: now })
            .where(and(eq(listingtemplate.id, id), isNull(listingtemplate.deletedAt)))
            .returning(),
        auditStatement(db, { ...audit, resourceId: id }, now),
    ]);
    return (results[0] as Listingtemplate[])[0] ?? null;
}
