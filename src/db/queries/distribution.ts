import { and, count, desc, eq, exists, inArray, isNull, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import type { AnySQLiteColumn } from "drizzle-orm/sqlite-core";
import { isConstraintError, runBatch } from "@/db/db";
import type { Database } from "@/db/db";
import { holdListingStockStrict, restoreListingStockStatement } from "@/db/queries/listing";
import type { Paged, PageParams } from "./pagination";
import { pageParams, paginate } from "./pagination";
import { distribution } from "@/db/schemas/distribution";
import { listing } from "@/db/schemas/listing";
import { user } from "@/db/schemas/user";

export type Distribution = typeof distribution.$inferSelect;

export type CreateDistributionInput = {
    listingId: string;
    partnerId: string;
    recipientId: string;
    qty: number;
    now: Date;
};

export async function createDistribution(
    db: Database,
    input: CreateDistributionInput,
): Promise<Distribution | null> {
    const [target] = await db
        .select({ id: listing.id, ownerId: listing.partnerId })
        .from(listing)
        .where(
            and(
                eq(listing.id, input.listingId),
                eq(listing.channel, "donation"),
                eq(listing.status, "active"),
                isNull(listing.deletedAt),
            ),
        )
        .limit(1);
    if (!target) {
        return null;
    }
    const [recipient] = await db
        .select({ id: user.id })
        .from(user)
        .where(
            and(
                eq(user.id, input.recipientId),
                eq(user.role, "verifiedRecipient"),
                isNull(user.deletedAt),
            ),
        )
        .limit(1);
    if (!recipient) {
        return null;
    }
    const distributionId = crypto.randomUUID();
    try {
        const results = await runBatch(db, [
            holdListingStockStrict(db, input.listingId, input.qty, input.now),
            db
                .insert(distribution)
                .values({
                    id: distributionId,
                    listingId: input.listingId,
                    partnerId: target.ownerId,
                    recipientId: input.recipientId,
                    qty: input.qty,
                    status: "open",
                    createdAt: input.now,
                })
                .returning(),
        ]);
        return (results[1] as Distribution[])[0] ?? null;
    } catch (error) {
        if (isConstraintError(error)) {
            return null;
        }
        throw error;
    }
}

export async function readDistributionById(db: Database, id: string): Promise<Distribution | null> {
    const [row] = await db
        .select()
        .from(distribution)
        .where(and(eq(distribution.id, id), isNull(distribution.deletedAt)))
        .limit(1);
    return (row as Distribution | undefined) ?? null;
}

function distributionListWhere(column: AnySQLiteColumn, userId: string): SQL {
    return and(eq(column, userId), isNull(distribution.deletedAt))!;
}

async function listDistributionsBy(
    db: Database,
    where: SQL,
    params: PageParams,
): Promise<Paged<Distribution>> {
    const itemsQuery = db
        .select()
        .from(distribution)
        .where(where)
        .orderBy(desc(distribution.createdAt))
        .limit(params.limit)
        .offset(params.offset);
    const countQuery = db.select({ count: count() }).from(distribution).where(where);
    return paginate<Distribution>(db, params, itemsQuery, countQuery);
}

export async function listMyDistributions(
    db: Database,
    volunteerId: string,
    page?: number,
    limit?: number,
): Promise<Paged<Distribution>> {
    return listDistributionsBy(
        db,
        distributionListWhere(distribution.volunteerId, volunteerId),
        pageParams(page, limit),
    );
}

export async function listIncomingDistributions(
    db: Database,
    recipientId: string,
    page?: number,
    limit?: number,
): Promise<Paged<Distribution>> {
    return listDistributionsBy(
        db,
        distributionListWhere(distribution.recipientId, recipientId),
        pageParams(page, limit),
    );
}

export async function listOwnDistributions(
    db: Database,
    partnerId: string,
    page?: number,
    limit?: number,
): Promise<Paged<Distribution>> {
    return listDistributionsBy(
        db,
        distributionListWhere(distribution.partnerId, partnerId),
        pageParams(page, limit),
    );
}

export async function acceptDistribution(
    db: Database,
    id: string,
    volunteerId: string,
    now: Date,
): Promise<Distribution | null> {
    const [row] = await db
        .update(distribution)
        .set({ status: "accepted", volunteerId, acceptedAt: now })
        .where(
            and(
                eq(distribution.id, id),
                eq(distribution.status, "open"),
                isNull(distribution.deletedAt),
            ),
        )
        .returning();
    return (row as Distribution | undefined) ?? null;
}

export async function pickupDistribution(
    db: Database,
    id: string,
    volunteerId: string,
    now: Date,
): Promise<Distribution | null> {
    const [row] = await db
        .update(distribution)
        .set({ status: "pickedup", pickedUpAt: now })
        .where(
            and(
                eq(distribution.id, id),
                eq(distribution.volunteerId, volunteerId),
                eq(distribution.status, "accepted"),
                isNull(distribution.deletedAt),
            ),
        )
        .returning();
    return (row as Distribution | undefined) ?? null;
}

export async function deliverDistribution(
    db: Database,
    id: string,
    volunteerId: string,
    now: Date,
): Promise<Distribution | null> {
    const [row] = await db
        .update(distribution)
        .set({ status: "delivered", deliveredAt: now })
        .where(
            and(
                eq(distribution.id, id),
                eq(distribution.volunteerId, volunteerId),
                eq(distribution.status, "pickedup"),
                isNull(distribution.deletedAt),
            ),
        )
        .returning();
    return (row as Distribution | undefined) ?? null;
}

export async function cancelDistribution(
    db: Database,
    id: string,
    partnerId: string,
    now: Date,
): Promise<Distribution | null> {
    const target = await readDistributionById(db, id);
    if (!target || target.partnerId !== partnerId) {
        return null;
    }
    const cancellableGuard: SQL = exists(
        db
            .select({ one: sql`1` })
            .from(distribution)
            .where(
                and(
                    eq(distribution.id, id),
                    eq(distribution.partnerId, partnerId),
                    inArray(distribution.status, ["open", "accepted"]),
                ),
            ),
    );
    const statements: BatchItem<"sqlite">[] = [
        restoreListingStockStatement(db, target.listingId, target.qty, now, cancellableGuard),
        db
            .update(distribution)
            .set({ status: "cancelled" })
            .where(
                and(
                    eq(distribution.id, id),
                    eq(distribution.partnerId, partnerId),
                    inArray(distribution.status, ["open", "accepted"]),
                ),
            )
            .returning({ id: distribution.id }),
    ];
    const results = await runBatch(db, statements);
    const flipped = (results[1] as { id: string }[])[0];
    if (!flipped) {
        return null;
    }
    return readDistributionById(db, id);
}
