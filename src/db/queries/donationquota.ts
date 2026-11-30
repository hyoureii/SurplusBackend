import { and, eq, gt, isNull, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { isConstraintError, runBatch } from "@/db/db";
import type { Database } from "@/db/db";
import { DAILY_DONATION_QUOTA, donationquota } from "@/db/schemas/donationquota";

export type DonationQuota = typeof donationquota.$inferSelect;

export function utcDay(now: Date): string {
    return now.toISOString().slice(0, 10);
}

export function quotaUpsertStatement(db: Database, userId: string, day: string, now: Date) {
    return db
        .insert(donationquota)
        .values({ id: crypto.randomUUID(), userId, day, used: 0, createdAt: now, updatedAt: now })
        .onConflictDoNothing({ target: [donationquota.userId, donationquota.day] });
}

export function consumeDonationQuotaStatement(
    db: Database,
    userId: string,
    day: string,
    now: Date,
) {
    return db
        .update(donationquota)
        .set({
            used: sql`(SELECT ${donationquota.used} + 1 FROM ${donationquota} WHERE ${donationquota.userId} = ${userId} AND ${donationquota.day} = ${day} AND ${donationquota.used} < ${DAILY_DONATION_QUOTA})`,
            updatedAt: now,
        })
        .where(and(eq(donationquota.userId, userId), eq(donationquota.day, day)))
        .returning({ used: donationquota.used });
}

export function refundDonationQuotaStatement(
    db: Database,
    userId: string,
    day: string,
    now: Date,
    guard?: SQL,
) {
    const conditions = [
        eq(donationquota.userId, userId),
        eq(donationquota.day, day),
        gt(donationquota.used, 0),
    ];
    if (guard) {
        conditions.push(guard);
    }
    return db
        .update(donationquota)
        .set({ used: sql`${donationquota.used} - 1`, updatedAt: now })
        .where(and(...conditions))
        .returning({ used: donationquota.used });
}

export async function readDonationQuotaForDay(
    db: Database,
    userId: string,
    day: string,
): Promise<DonationQuota | null> {
    const [row] = await db
        .select()
        .from(donationquota)
        .where(
            and(
                eq(donationquota.userId, userId),
                eq(donationquota.day, day),
                isNull(donationquota.deletedAt),
            ),
        )
        .limit(1);
    return row ?? null;
}

export async function consumeDonationQuota(
    db: Database,
    userId: string,
    day: string,
    now: Date,
): Promise<number | null> {
    try {
        const results = await runBatch(db, [
            quotaUpsertStatement(db, userId, day, now),
            consumeDonationQuotaStatement(db, userId, day, now),
        ]);
        const consumed = (results[1] as { used: number }[])[0];
        return consumed ? consumed.used : null;
    } catch (error) {
        if (isConstraintError(error)) {
            return null;
        }
        throw error;
    }
}

export async function refundDonationQuota(
    db: Database,
    userId: string,
    day: string,
    now: Date,
): Promise<number | null> {
    const rows = await refundDonationQuotaStatement(db, userId, day, now);
    return rows[0]?.used ?? null;
}
