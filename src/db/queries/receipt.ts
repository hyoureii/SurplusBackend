import { and, count, desc, eq, gte, isNull, lt, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import type { SQLiteColumn } from "drizzle-orm/sqlite-core";
import type { Database } from "@/db/db";
import type { Paged } from "./pagination";
import { pageParams, paginate } from "./pagination";
import { distribution } from "@/db/schemas/distribution";
import { listing } from "@/db/schemas/listing";
import { receipt, receiptInsertSchema } from "@/db/schemas/receipt";
import { reservation } from "@/db/schemas/reservation";
import type { z } from "zod";

export type Receipt = typeof receipt.$inferSelect;
export type ReceiptInsertValues = z.infer<typeof receiptInsertSchema>;

export async function createReceipt(db: Database, values: ReceiptInsertValues): Promise<Receipt> {
    const [row] = await db.insert(receipt).values(values).returning();
    return row as Receipt;
}

export async function readMyReceipts(
    db: Database,
    consumerId: string,
    page?: number,
    limit?: number,
): Promise<Paged<Receipt>> {
    const params = pageParams(page, limit);
    const where = and(eq(receipt.consumerId, consumerId), isNull(receipt.deletedAt));
    const itemsQuery = db
        .select()
        .from(receipt)
        .where(where)
        .orderBy(desc(receipt.issuedAt))
        .limit(params.limit)
        .offset(params.offset);
    const countQuery = db.select({ count: count() }).from(receipt).where(where);
    return paginate<Receipt>(db, params, itemsQuery, countQuery);
}

export async function listPartnerReceipts(
    db: Database,
    partnerId: string,
    page?: number,
    limit?: number,
): Promise<Paged<Receipt>> {
    const params = pageParams(page, limit);
    const where = and(eq(receipt.partnerId, partnerId), isNull(receipt.deletedAt));
    const itemsQuery = db
        .select()
        .from(receipt)
        .where(where)
        .orderBy(desc(receipt.issuedAt))
        .limit(params.limit)
        .offset(params.offset);
    const countQuery = db.select({ count: count() }).from(receipt).where(where);
    return paginate<Receipt>(db, params, itemsQuery, countQuery);
}

export type PartnerCsrSummary = {
    donatedItems: number;
    completedDistributions: number;
};

export type CsrRange = { start?: Date; end?: Date };

function withinRange(column: SQLiteColumn, range: CsrRange): SQL[] {
    const conditions: SQL[] = [];
    if (range.start) {
        conditions.push(gte(column, range.start));
    }
    if (range.end) {
        conditions.push(lt(column, range.end));
    }
    return conditions;
}

export async function summarizePartnerCsr(
    db: Database,
    partnerId: string,
    range: CsrRange = {},
): Promise<PartnerCsrSummary> {
    const [donated, delivered] = await db.batch([
        db
            .select({ items: sql<number>`COALESCE(SUM(${receipt.qty}), 0)` })
            .from(receipt)
            .innerJoin(reservation, eq(receipt.reservationId, reservation.id))
            .innerJoin(listing, eq(reservation.listingId, listing.id))
            .where(
                and(
                    eq(receipt.partnerId, partnerId),
                    eq(listing.channel, "donation"),
                    isNull(receipt.deletedAt),
                    ...withinRange(receipt.issuedAt, range),
                ),
            ),
        db
            .select({
                items: sql<number>`COALESCE(SUM(${distribution.qty}), 0)`,
                count: count(),
            })
            .from(distribution)
            .where(
                and(
                    eq(distribution.partnerId, partnerId),
                    eq(distribution.status, "delivered"),
                    isNull(distribution.deletedAt),
                    ...withinRange(distribution.deliveredAt, range),
                ),
            ),
    ]);
    return {
        donatedItems: (donated[0]?.items ?? 0) + (delivered[0]?.items ?? 0),
        completedDistributions: delivered[0]?.count ?? 0,
    };
}
