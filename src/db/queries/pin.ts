import { and, eq, exists, gte, isNull, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import type { Database } from "@/db/db";
import { PIN_MAX_ATTEMPTS, pin } from "@/db/schemas/pin";
import { reservation } from "@/db/schemas/reservation";

export type Pin = typeof pin.$inferSelect;

export async function hashPin(pin: string): Promise<string> {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(pin));
    return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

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
