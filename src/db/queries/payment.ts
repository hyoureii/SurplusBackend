import { and, eq, exists, isNull, sql } from "drizzle-orm";
import { runBatch } from "@/db/db";
import type { Database } from "@/db/db";
import { auditStatement } from "@/db/queries/auditlog";
import type { AuditEntry } from "@/db/queries/auditlog";
import { expireReservationStatements, readExpiringReservation } from "@/db/queries/reservation";
import { payment } from "@/db/schemas/payment";
import { pin } from "@/db/schemas/pin";
import { reservation } from "@/db/schemas/reservation";

export type Payment = typeof payment.$inferSelect;
export async function readPaymentByReservation(
    db: Database,
    reservationId: string,
): Promise<Payment | null> {
    const [row] = await db
        .select()
        .from(payment)
        .where(and(eq(payment.reservationId, reservationId), isNull(payment.deletedAt)))
        .limit(1);
    return (row as Payment | undefined) ?? null;
}

export async function upsertPaymentSession(
    db: Database,
    input: { reservationId: string; xenditSessionId: string; grossAmount: number; now: Date },
    audit: AuditEntry,
): Promise<Payment | null> {
    const results = await runBatch(db, [
        db
            .insert(payment)
            .values({
                id: crypto.randomUUID(),
                reservationId: input.reservationId,
                xenditSessionId: input.xenditSessionId,
                grossAmount: input.grossAmount,
                status: "pending",
                createdAt: input.now,
                updatedAt: input.now,
            })
            .onConflictDoUpdate({
                target: payment.reservationId,
                set: {
                    xenditSessionId: input.xenditSessionId,
                    grossAmount: input.grossAmount,
                    status: "pending",
                    xenditPaymentId: null,
                    rawPayload: null,
                    updatedAt: input.now,
                },
            })
            .returning(),
        auditStatement(db, { ...audit, resourceId: input.reservationId }, input.now),
        db
            .update(reservation)
            .set({
                paymentId: sql`(SELECT ${payment.id} FROM ${payment} WHERE ${payment.reservationId} = ${input.reservationId})`,
                updatedAt: input.now,
            })
            .where(eq(reservation.id, input.reservationId)),
    ]);
    return (results[0] as Payment[])[0] ?? null;
}

function pendingSessionCondition(reservationId: string, xenditSessionId: string) {
    return and(
        eq(payment.reservationId, reservationId),
        eq(payment.xenditSessionId, xenditSessionId),
        eq(payment.status, "pending"),
        isNull(payment.deletedAt),
    );
}

export async function completePaymentSession(
    db: Database,
    input: {
        reservationId: string;
        xenditSessionId: string;
        xenditPaymentId: string;
        rawPayload: string;
        pinHash: string;
        now: Date;
    },
    audit: AuditEntry,
): Promise<Payment | null> {
    const pinId = crypto.randomUUID();
    const results = await runBatch(db, [
        db
            .update(payment)
            .set({
                status: "completed",
                xenditPaymentId: input.xenditPaymentId,
                rawPayload: input.rawPayload,
                updatedAt: input.now,
            })
            .where(
                and(
                    pendingSessionCondition(input.reservationId, input.xenditSessionId),
                    exists(
                        db
                            .select({ one: sql`1` })
                            .from(reservation)
                            .where(
                                and(
                                    eq(reservation.id, input.reservationId),
                                    eq(reservation.status, "pending"),
                                    isNull(reservation.deletedAt),
                                ),
                            ),
                    ),
                ),
            )
            .returning(),
        auditStatement(db, { ...audit, resourceId: input.reservationId }, input.now),
        db
            .update(reservation)
            .set({ status: "confirmed", updatedAt: input.now })
            .where(
                and(
                    eq(reservation.id, input.reservationId),
                    eq(reservation.status, "pending"),
                    isNull(reservation.deletedAt),
                    exists(
                        db
                            .select({ one: sql`1` })
                            .from(payment)
                            .where(
                                and(
                                    eq(payment.reservationId, input.reservationId),
                                    eq(payment.status, "completed"),
                                    eq(payment.xenditPaymentId, input.xenditPaymentId),
                                ),
                            ),
                    ),
                ),
            ),
        db
            .insert(pin)
            .select(
                sql`SELECT ${pinId}, ${input.reservationId}, ${input.pinHash}, 0, ${input.now.getTime()}, NULL WHERE changes() > 0`,
            ),
        db
            .update(reservation)
            .set({ pinId })
            .where(
                and(
                    eq(reservation.id, input.reservationId),
                    exists(
                        db
                            .select({ one: sql`1` })
                            .from(pin)
                            .where(eq(pin.id, pinId)),
                    ),
                ),
            ),
    ]);
    return (results[0] as Payment[])[0] ?? null;
}

export async function expirePaymentSession(
    db: Database,
    input: { reservationId: string; xenditSessionId: string; rawPayload: string; now: Date },
    audit: AuditEntry,
): Promise<Payment | null> {
    const target = await readExpiringReservation(db, input.reservationId, ["pending"]);
    const pendingGuard = exists(
        db
            .select({ one: sql`1` })
            .from(payment)
            .where(pendingSessionCondition(input.reservationId, input.xenditSessionId)),
    );
    const results = await runBatch(db, [
        ...(target
            ? expireReservationStatements(db, target, input.now, ["pending"], pendingGuard)
            : []),
        db
            .update(payment)
            .set({ status: "expired", rawPayload: input.rawPayload, updatedAt: input.now })
            .where(pendingSessionCondition(input.reservationId, input.xenditSessionId))
            .returning(),
        auditStatement(db, { ...audit, resourceId: input.reservationId }, input.now),
    ]);
    return (results[results.length - 2] as Payment[])[0] ?? null;
}
