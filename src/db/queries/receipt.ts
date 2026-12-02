import { and, asc, count, desc, eq, gte, isNull, like, lt, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import type { SQLiteColumn } from "drizzle-orm/sqlite-core";
import type { Database } from "@/db/db";
import type { Paged } from "./pagination";
import { pageParams, paginate } from "./pagination";
import { distribution } from "@/db/schemas/distribution";
import { receipt, receiptInsertSchema } from "@/db/schemas/receipt";
import { user } from "@/db/schemas/user";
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
            .where(
                and(
                    eq(receipt.partnerId, partnerId),
                    like(receipt.orderCode, "DN-%"),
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

export type LeaderboardWindow = { start: Date; end: Date };

export type PartnerLeaderboardRow = {
    partnerId: string;
    name: string;
    imageUrl: string | null;
    soldItems: number;
    donatedItems: number;
    totalItems: number;
};

export async function summarizePartnerLeaderboard(
    db: Database,
    window: LeaderboardWindow,
): Promise<PartnerLeaderboardRow[]> {
    const [receiptRows, deliveredRows] = await db.batch([
        db
            .select({
                partnerId: receipt.partnerId,
                name: user.name,
                imageUrl: user.image,
                soldItems: sql<number>`COALESCE(SUM(CASE WHEN ${receipt.orderCode} LIKE 'DS-%' THEN ${receipt.qty} ELSE 0 END), 0)`,
                donatedReceiptItems: sql<number>`COALESCE(SUM(CASE WHEN ${receipt.orderCode} LIKE 'DN-%' THEN ${receipt.qty} ELSE 0 END), 0)`,
            })
            .from(receipt)
            .innerJoin(user, eq(receipt.partnerId, user.id))
            .where(
                and(
                    isNull(receipt.deletedAt),
                    gte(receipt.issuedAt, window.start),
                    lt(receipt.issuedAt, window.end),
                    isNull(user.deletedAt),
                ),
            )
            .groupBy(receipt.partnerId),
        db
            .select({
                partnerId: distribution.partnerId,
                name: user.name,
                imageUrl: user.image,
                deliveredDonations: sql<number>`COALESCE(SUM(${distribution.qty}), 0)`,
            })
            .from(distribution)
            .innerJoin(user, eq(distribution.partnerId, user.id))
            .where(
                and(
                    eq(distribution.status, "delivered"),
                    isNull(distribution.deletedAt),
                    gte(distribution.deliveredAt, window.start),
                    lt(distribution.deliveredAt, window.end),
                    isNull(user.deletedAt),
                ),
            )
            .groupBy(distribution.partnerId),
    ]);
    const merged = new Map<
        string,
        { name: string; imageUrl: string | null; soldItems: number; donatedItems: number }
    >();
    for (const row of receiptRows) {
        merged.set(row.partnerId, {
            name: row.name,
            imageUrl: row.imageUrl,
            soldItems: row.soldItems,
            donatedItems: row.donatedReceiptItems,
        });
    }
    for (const row of deliveredRows) {
        const existing = merged.get(row.partnerId);
        if (existing) {
            existing.donatedItems += row.deliveredDonations;
        } else {
            merged.set(row.partnerId, {
                name: row.name,
                imageUrl: row.imageUrl,
                soldItems: 0,
                donatedItems: row.deliveredDonations,
            });
        }
    }
    return [...merged]
        .map(([partnerId, totals]) => ({
            partnerId,
            name: totals.name,
            imageUrl: totals.imageUrl,
            soldItems: totals.soldItems,
            donatedItems: totals.donatedItems,
            totalItems: totals.soldItems + totals.donatedItems,
        }))
        .sort(
            (a, b) =>
                b.totalItems - a.totalItems ||
                (a.partnerId < b.partnerId ? -1 : a.partnerId > b.partnerId ? 1 : 0),
        )
        .slice(0, 50);
}

export type ConsumerLeaderboardRow = {
    consumerId: string;
    name: string;
    imageUrl: string | null;
    boughtItems: number;
};

export async function summarizeConsumerLeaderboard(
    db: Database,
    window: LeaderboardWindow,
): Promise<ConsumerLeaderboardRow[]> {
    return db
        .select({
            consumerId: receipt.consumerId,
            name: user.name,
            imageUrl: user.image,
            boughtItems: sql<number>`COALESCE(SUM(${receipt.qty}), 0)`,
        })
        .from(receipt)
        .innerJoin(user, eq(receipt.consumerId, user.id))
        .where(
            and(
                isNull(receipt.deletedAt),
                like(receipt.orderCode, "DS-%"),
                gte(receipt.issuedAt, window.start),
                lt(receipt.issuedAt, window.end),
                isNull(user.deletedAt),
            ),
        )
        .groupBy(receipt.consumerId)
        .orderBy(desc(sql`COALESCE(SUM(${receipt.qty}), 0)`), asc(receipt.consumerId))
        .limit(50);
}
