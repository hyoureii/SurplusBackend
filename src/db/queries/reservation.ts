import { and, count, desc, eq, exists, inArray, isNull, lt, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import { isConstraintError, runBatch } from "@/db/db";
import type { Database } from "@/db/db";
import { auditStatement } from "@/db/queries/auditlog";
import type { AuditEntry } from "@/db/queries/auditlog";
import { holdListingStockStrict, restoreListingStockStatement } from "@/db/queries/listing";
import {
    consumeDonationQuotaStatement,
    quotaUpsertStatement,
    refundDonationQuotaStatement,
    utcDay,
} from "@/db/queries/donationquota";
import {
    orderCodeStatement,
    sequenceIncrementStatement,
    sequenceUpsertStatement,
} from "@/db/queries/ordersequence";
import {
    invalidatePinStatement,
    lockPinStatement,
    pinInsertStatement,
    unlockedPinGuard,
} from "@/db/queries/pin";
import type { Paged } from "./pagination";
import { pageParams, paginate } from "./pagination";
import { PIN_MAX_ATTEMPTS, pin } from "@/db/schemas/pin";
import { listing } from "@/db/schemas/listing";
import { location } from "@/db/schemas/location";
import { receipt } from "@/db/schemas/receipt";
import { reservation, reservationStatus } from "@/db/schemas/reservation";
import type { z } from "zod";

export type Reservation = typeof reservation.$inferSelect;
export type ReservationStatus = z.infer<typeof reservationStatus>;

const reservationListSelection = {
    id: reservation.id,
    orderCode: reservation.orderCode,
    listingId: reservation.listingId,
    partnerId: reservation.partnerId,
    consumerId: reservation.consumerId,
    qty: reservation.qty,
    totalPrice: reservation.totalPrice,
    pickupBy: reservation.pickupBy,
    locationId: reservation.locationId,
    status: reservation.status,
    paymentId: reservation.paymentId,
    pinId: reservation.pinId,
    receiptId: reservation.receiptId,
    pinAttempts: reservation.pinAttempts,
    createdAt: reservation.createdAt,
    listingTitle: listing.title,
    listingImageKey: listing.imageKey,
    listingChannel: listing.channel,
};

export type ReservationListItem = {
    id: string;
    orderCode: string;
    listingId: string;
    partnerId: string;
    consumerId: string;
    qty: number;
    totalPrice: number;
    pickupBy: Date;
    locationId: string;
    status: ReservationStatus;
    paymentId: string | null;
    pinId: string | null;
    receiptId: string | null;
    pinAttempts: number;
    createdAt: Date;
    listingTitle: string;
    listingImageKey: string;
    listingChannel: string;
};

export type CreateReservationInput = {
    listingId: string;
    consumerId: string;
    qty: number;
    pickupBy?: Date;
    now: Date;
};

export type CreateDonationReservationInput = CreateReservationInput & { pinHash: string };

function clampPickupBy(pickupBy: Date | undefined, safeUntil: Date): Date {
    if (!pickupBy || pickupBy > safeUntil) {
        return safeUntil;
    }
    return pickupBy;
}

async function readReservableListing(
    db: Database,
    channel: "discount" | "donation",
    listingId: string,
) {
    const [row] = await db
        .select({
            id: listing.id,
            partnerId: listing.partnerId,
            discountedPrice: listing.discountedPrice,
            safeUntil: listing.safeUntil,
            locationId: location.id,
        })
        .from(listing)
        .innerJoin(
            location,
            and(eq(location.userId, listing.partnerId), isNull(location.deletedAt)),
        )
        .where(
            and(
                eq(listing.id, listingId),
                eq(listing.channel, channel),
                eq(listing.status, "active"),
                isNull(listing.deletedAt),
            ),
        )
        .limit(1);
    return row ?? null;
}

export async function readMyReservations(
    db: Database,
    consumerId: string,
    page?: number,
    limit?: number,
): Promise<Paged<ReservationListItem>> {
    const params = pageParams(page, limit);
    const where = and(eq(reservation.consumerId, consumerId), isNull(reservation.deletedAt));
    const itemsQuery = db
        .select(reservationListSelection)
        .from(reservation)
        .innerJoin(listing, eq(reservation.listingId, listing.id))
        .where(where)
        .orderBy(desc(reservation.createdAt))
        .limit(params.limit)
        .offset(params.offset);
    const countQuery = db.select({ count: count() }).from(reservation).where(where);
    return paginate<ReservationListItem>(db, params, itemsQuery, countQuery);
}

export async function listPartnerReservations(
    db: Database,
    partnerId: string,
    page?: number,
    limit?: number,
): Promise<Paged<ReservationListItem>> {
    const params = pageParams(page, limit);
    const where = and(eq(reservation.partnerId, partnerId), isNull(reservation.deletedAt));
    const itemsQuery = db
        .select(reservationListSelection)
        .from(reservation)
        .innerJoin(listing, eq(reservation.listingId, listing.id))
        .where(where)
        .orderBy(desc(reservation.createdAt))
        .limit(params.limit)
        .offset(params.offset);
    const countQuery = db.select({ count: count() }).from(reservation).where(where);
    return paginate<ReservationListItem>(db, params, itemsQuery, countQuery);
}

export async function readReservationByOrderCode(
    db: Database,
    orderCode: string,
): Promise<Reservation | null> {
    const [row] = await db
        .select()
        .from(reservation)
        .where(and(eq(reservation.orderCode, orderCode), isNull(reservation.deletedAt)))
        .limit(1);
    return (row as Reservation | undefined) ?? null;
}

export async function readReservationById(db: Database, id: string): Promise<Reservation | null> {
    const [row] = await db
        .select()
        .from(reservation)
        .where(and(eq(reservation.id, id), isNull(reservation.deletedAt)))
        .limit(1);
    return (row as Reservation | undefined) ?? null;
}

export async function readReservationDetailById(
    db: Database,
    id: string,
): Promise<ReservationListItem | null> {
    const [row] = await db
        .select(reservationListSelection)
        .from(reservation)
        .innerJoin(listing, eq(reservation.listingId, listing.id))
        .where(and(eq(reservation.id, id), isNull(reservation.deletedAt)))
        .limit(1);
    return (row as ReservationListItem | undefined) ?? null;
}

export async function createDiscountReservation(
    db: Database,
    input: CreateReservationInput,
    audit: AuditEntry,
): Promise<Reservation | null> {
    const target = await readReservableListing(db, "discount", input.listingId);
    if (!target) {
        return null;
    }
    const now = input.now;
    const reservationId = crypto.randomUUID();
    const pickupBy = clampPickupBy(input.pickupBy, target.safeUntil);
    try {
        const results = await runBatch(db, [
            sequenceUpsertStatement(db, "discount"),
            sequenceIncrementStatement(db, "discount"),
            holdListingStockStrict(db, input.listingId, input.qty, now),
            db
                .insert(reservation)
                .values({
                    id: reservationId,
                    orderCode: orderCodeStatement("discount"),
                    listingId: input.listingId,
                    partnerId: target.partnerId,
                    consumerId: input.consumerId,
                    qty: input.qty,
                    totalPrice: (target.discountedPrice ?? 0) * input.qty,
                    pickupBy,
                    locationId: target.locationId,
                    status: "pending",
                    createdAt: now,
                    updatedAt: now,
                })
                .returning(),
            auditStatement(db, { ...audit, resourceId: reservationId }, now),
        ]);
        return (results[3] as Reservation[])[0] ?? null;
    } catch (error) {
        if (isConstraintError(error)) {
            return null;
        }
        throw error;
    }
}

export async function createDonationReservation(
    db: Database,
    input: CreateDonationReservationInput,
    audit: AuditEntry,
): Promise<Reservation | null> {
    const target = await readReservableListing(db, "donation", input.listingId);
    if (!target) {
        return null;
    }
    const now = input.now;
    const day = utcDay(now);
    const reservationId = crypto.randomUUID();
    const pinId = crypto.randomUUID();
    const pickupBy = clampPickupBy(input.pickupBy, target.safeUntil);
    try {
        const results = await runBatch(db, [
            quotaUpsertStatement(db, input.consumerId, day, now),
            consumeDonationQuotaStatement(db, input.consumerId, day, now),
            holdListingStockStrict(db, input.listingId, input.qty, now),
            sequenceUpsertStatement(db, "donation"),
            sequenceIncrementStatement(db, "donation"),
            db
                .insert(reservation)
                .values({
                    id: reservationId,
                    orderCode: orderCodeStatement("donation"),
                    listingId: input.listingId,
                    partnerId: target.partnerId,
                    consumerId: input.consumerId,
                    qty: input.qty,
                    totalPrice: 0,
                    pickupBy,
                    locationId: target.locationId,
                    status: "confirmed",
                    createdAt: now,
                    updatedAt: now,
                })
                .returning(),
            auditStatement(db, { ...audit, resourceId: reservationId }, now),
            pinInsertStatement(db, {
                id: pinId,
                reservationId,
                pinHash: input.pinHash,
                now,
            }),
            db.update(reservation).set({ pinId }).where(eq(reservation.id, reservationId)),
        ]);
        const created = (results[5] as Reservation[])[0];
        return created ? { ...created, pinId } : null;
    } catch (error) {
        if (isConstraintError(error)) {
            return null;
        }
        throw error;
    }
}

export async function cancelReservation(
    db: Database,
    reservationId: string,
    cancelledById: string,
    now: Date,
    audit: AuditEntry,
): Promise<Reservation | null> {
    const [target] = await db
        .select({
            id: reservation.id,
            status: reservation.status,
            listingId: reservation.listingId,
            qty: reservation.qty,
            consumerId: reservation.consumerId,
            createdAt: reservation.createdAt,
            channel: listing.channel,
        })
        .from(reservation)
        .innerJoin(listing, eq(reservation.listingId, listing.id))
        .where(and(eq(reservation.id, reservationId), isNull(reservation.deletedAt)))
        .limit(1);
    if (!target || !(target.status === "pending" || target.status === "confirmed")) {
        return null;
    }
    const activeGuard: SQL = exists(
        db
            .select({ one: sql`1` })
            .from(reservation)
            .where(
                and(
                    eq(reservation.id, reservationId),
                    inArray(reservation.status, ["pending", "confirmed"]),
                ),
            ),
    );
    const statements: BatchItem<"sqlite">[] = [
        restoreListingStockStatement(db, target.listingId, target.qty, now, activeGuard),
        invalidatePinStatement(db, reservationId, now, activeGuard),
        db
            .update(reservation)
            .set({ status: "cancelled", cancelledById, updatedAt: now })
            .where(
                and(
                    eq(reservation.id, reservationId),
                    inArray(reservation.status, ["pending", "confirmed"]),
                ),
            )
            .returning({ id: reservation.id }),
    ];
    if (target.channel === "donation") {
        statements.splice(
            1,
            0,
            refundDonationQuotaStatement(
                db,
                target.consumerId,
                utcDay(target.createdAt),
                now,
                activeGuard,
            ),
        );
    }
    const flipIndex = statements.length - 1;
    statements.push(auditStatement(db, { ...audit, resourceId: reservationId }, now));
    const results = await runBatch(db, statements);
    const flipped = (results[flipIndex] as { id: string }[])[0];
    if (!flipped) {
        return null;
    }
    return readReservationById(db, reservationId);
}

export type PinAttemptResult = {
    attempts: number;
    locked: boolean;
};

export async function recordFailedPinAttempt(
    db: Database,
    reservationId: string,
    now: Date,
    audit: AuditEntry,
): Promise<PinAttemptResult | null> {
    const results = await runBatch(db, [
        db
            .update(reservation)
            .set({ pinAttempts: sql`${reservation.pinAttempts} + 1`, updatedAt: now })
            .where(
                and(
                    eq(reservation.id, reservationId),
                    eq(reservation.status, "confirmed"),
                    isNull(reservation.deletedAt),
                    unlockedPinGuard(db, reservationId),
                ),
            )
            .returning({ pinAttempts: reservation.pinAttempts }),
        auditStatement(db, { ...audit, resourceId: reservationId }, now),
        lockPinStatement(db, reservationId),
    ]);
    const attemptRows = results[0] as { pinAttempts: number }[];
    const incremented = attemptRows[0];
    if (!incremented) {
        return null;
    }
    return {
        attempts: incremented.pinAttempts,
        locked: incremented.pinAttempts >= PIN_MAX_ATTEMPTS,
    };
}

export async function unlockReservationPin(
    db: Database,
    reservationId: string,
    now: Date,
    audit: AuditEntry,
): Promise<Reservation | null> {
    const target = await readReservationById(db, reservationId);
    if (!target) {
        return null;
    }
    await runBatch(db, [
        db
            .update(pin)
            .set({ locked: false })
            .where(and(eq(pin.reservationId, reservationId), isNull(pin.deletedAt))),
        db
            .update(reservation)
            .set({ pinAttempts: 0, updatedAt: now })
            .where(eq(reservation.id, reservationId)),
        auditStatement(db, { ...audit, resourceId: reservationId }, now),
    ]);
    return readReservationById(db, reservationId);
}

export async function completeValidatedReservation(
    db: Database,
    reservationId: string,
    now: Date,
    audit: AuditEntry,
): Promise<{ reservation: Reservation; receiptId: string } | null> {
    const [target] = await db
        .select({
            id: reservation.id,
            status: reservation.status,
            orderCode: reservation.orderCode,
            partnerId: reservation.partnerId,
            consumerId: reservation.consumerId,
            qty: reservation.qty,
            totalPrice: reservation.totalPrice,
            listingTitle: listing.title,
        })
        .from(reservation)
        .innerJoin(listing, eq(reservation.listingId, listing.id))
        .where(and(eq(reservation.id, reservationId), isNull(reservation.deletedAt)))
        .limit(1);
    if (!target || target.status !== "confirmed") {
        return null;
    }
    const receiptId = crypto.randomUUID();
    try {
        await runBatch(db, [
            db.insert(receipt).values({
                id: receiptId,
                reservationId,
                partnerId: target.partnerId,
                consumerId: target.consumerId,
                orderCode: target.orderCode,
                title: target.listingTitle,
                qty: target.qty,
                totalAmount: target.totalPrice,
                issuedAt: now,
                createdAt: now,
            }),
            db
                .update(reservation)
                .set({ status: "completed", receiptId, updatedAt: now })
                .where(and(eq(reservation.id, reservationId), eq(reservation.status, "confirmed"))),
            auditStatement(db, { ...audit, resourceId: reservationId }, now),
            invalidatePinStatement(db, reservationId, now),
        ]);
    } catch (error) {
        if (isConstraintError(error)) {
            return null;
        }
        throw error;
    }
    const completed = await readReservationById(db, reservationId);
    if (!completed) {
        return null;
    }
    return { reservation: completed, receiptId };
}

export type ReservationExpiryFilter = {
    id?: string;
    consumerId?: string;
    partnerId?: string;
};

export type ExpiringReservation = {
    id: string;
    listingId: string;
    qty: number;
    consumerId: string;
    createdAt: Date;
    channel: string;
};

const expirableStatuses: ReservationStatus[] = ["pending", "confirmed"];

export function expireReservationStatements(
    db: Database,
    item: ExpiringReservation,
    now: Date,
    fromStatuses: ReservationStatus[] = expirableStatuses,
    guard?: SQL,
): BatchItem<"sqlite">[] {
    const flipCondition = and(
        eq(reservation.id, item.id),
        inArray(reservation.status, fromStatuses),
        guard,
    );
    const activeGuard: SQL = exists(
        db
            .select({ one: sql`1` })
            .from(reservation)
            .where(flipCondition),
    );
    const statements: BatchItem<"sqlite">[] = [
        restoreListingStockStatement(db, item.listingId, item.qty, now, activeGuard),
    ];
    if (item.channel === "donation") {
        statements.push(
            refundDonationQuotaStatement(
                db,
                item.consumerId,
                utcDay(item.createdAt),
                now,
                activeGuard,
            ),
        );
    }
    statements.push(
        invalidatePinStatement(db, item.id, now, activeGuard),
        db
            .update(reservation)
            .set({ status: "expired", updatedAt: now })
            .where(flipCondition)
            .returning({ id: reservation.id }),
    );
    return statements;
}

export async function expireStaleReservations(
    db: Database,
    now: Date,
    filter: ReservationExpiryFilter = {},
): Promise<string[]> {
    const conditions: SQL[] = [
        inArray(reservation.status, expirableStatuses),
        lt(reservation.pickupBy, now),
        isNull(reservation.deletedAt),
    ];
    if (filter.id) {
        conditions.push(eq(reservation.id, filter.id));
    }
    if (filter.consumerId) {
        conditions.push(eq(reservation.consumerId, filter.consumerId));
    }
    if (filter.partnerId) {
        conditions.push(eq(reservation.partnerId, filter.partnerId));
    }
    const stale = await db
        .select({
            id: reservation.id,
            listingId: reservation.listingId,
            qty: reservation.qty,
            consumerId: reservation.consumerId,
            createdAt: reservation.createdAt,
            channel: listing.channel,
        })
        .from(reservation)
        .innerJoin(listing, eq(reservation.listingId, listing.id))
        .where(and(...conditions));
    if (stale.length === 0) {
        return [];
    }
    const statements: BatchItem<"sqlite">[] = [];
    const flipIndexes: number[] = [];
    for (const item of stale) {
        statements.push(...expireReservationStatements(db, item, now));
        flipIndexes.push(statements.length - 1);
    }
    const results = await runBatch(db, statements);
    return flipIndexes.flatMap((index) => {
        const rows = (results[index] ?? []) as { id: string }[];
        return rows.map((row) => row.id);
    });
}

export async function readExpiringReservation(
    db: Database,
    reservationId: string,
    fromStatuses: ReservationStatus[] = expirableStatuses,
): Promise<ExpiringReservation | null> {
    const [row] = await db
        .select({
            id: reservation.id,
            listingId: reservation.listingId,
            qty: reservation.qty,
            consumerId: reservation.consumerId,
            createdAt: reservation.createdAt,
            channel: listing.channel,
        })
        .from(reservation)
        .innerJoin(listing, eq(reservation.listingId, listing.id))
        .where(
            and(
                eq(reservation.id, reservationId),
                inArray(reservation.status, fromStatuses),
                isNull(reservation.deletedAt),
            ),
        )
        .limit(1);
    return row ?? null;
}
