import { and, eq, exists, gte, isNull, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { runBatch } from "@/db/db";
import type { Database } from "@/db/db";
import { auditStatement } from "@/db/queries/auditlog";
import type { AuditEntry } from "@/db/queries/auditlog";
import { PIN_MAX_ATTEMPTS, pin } from "@/db/schemas/pin";
import { reservation } from "@/db/schemas/reservation";

export type Pin = typeof pin.$inferSelect;

export function pinInsertStatement(
    db: Database,
    input: { id: string; reservationId: string; pinHash: string; now: Date },
) {
    return db.insert(pin).values({
        id: input.id,
        reservationId: input.reservationId,
        pinHash: input.pinHash,
        locked: false,
        createdAt: input.now,
    });
}

export async function rotatePin(
    db: Database,
    input: { reservationId: string; pinHash: string; now: Date },
    audit: AuditEntry,
): Promise<Pin | null> {
    const results = await runBatch(db, [
        db
            .update(pin)
            .set({ pinHash: input.pinHash })
            .where(
                and(
                    eq(pin.reservationId, input.reservationId),
                    eq(pin.locked, false),
                    isNull(pin.deletedAt),
                ),
            )
            .returning(),
        auditStatement(db, { ...audit, resourceId: input.reservationId }, input.now),
    ]);
    return (results[0] as Pin[])[0] ?? null;
}

export function unlockedPinGuard(db: Database, reservationId: string): SQL {
    return exists(
        db
            .select({ one: sql`1` })
            .from(pin)
            .where(
                and(
                    eq(pin.reservationId, reservationId),
                    eq(pin.locked, false),
                    isNull(pin.deletedAt),
                ),
            ),
    );
}

export function lockPinStatement(db: Database, reservationId: string) {
    return db
        .update(pin)
        .set({ locked: true })
        .where(
            and(
                eq(pin.reservationId, reservationId),
                isNull(pin.deletedAt),
                exists(
                    db
                        .select({ one: sql`1` })
                        .from(reservation)
                        .where(
                            and(
                                eq(reservation.id, reservationId),
                                gte(reservation.pinAttempts, PIN_MAX_ATTEMPTS),
                            ),
                        ),
                ),
            ),
        );
}

export function invalidatePinStatement(
    db: Database,
    reservationId: string,
    now: Date,
    guard?: SQL,
) {
    const conditions = [eq(pin.reservationId, reservationId), isNull(pin.deletedAt)];
    if (guard) {
        conditions.push(guard);
    }
    return db
        .update(pin)
        .set({ deletedAt: now })
        .where(and(...conditions));
}

export type ReservationPinState = {
    id: string;
    status: string;
    pinAttempts: number;
    partnerId: string;
    pinHash: string | null;
    pinLocked: boolean | null;
};

export async function readReservationPinState(
    db: Database,
    reservationId: string,
): Promise<ReservationPinState | null> {
    const [row] = await db
        .select({
            id: reservation.id,
            status: reservation.status,
            pinAttempts: reservation.pinAttempts,
            partnerId: reservation.partnerId,
            pinHash: pin.pinHash,
            pinLocked: pin.locked,
        })
        .from(reservation)
        .leftJoin(pin, and(eq(pin.reservationId, reservation.id), isNull(pin.deletedAt)))
        .where(and(eq(reservation.id, reservationId), isNull(reservation.deletedAt)))
        .limit(1);
    return row ?? null;
}

export async function readPinByReservationId(
    db: Database,
    reservationId: string,
): Promise<Pin | null> {
    const [row] = await db
        .select()
        .from(pin)
        .where(and(eq(pin.reservationId, reservationId), isNull(pin.deletedAt)))
        .limit(1);
    return row ?? null;
}
