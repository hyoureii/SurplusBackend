import { and, eq, isNull } from "drizzle-orm";
import type { Database } from "@/db/db";
import { payment } from "@/db/schemas/payment";

export type Payment = typeof payment.$inferSelect;
export type PaymentStatus = (typeof paymentStatusValues)[number];

const paymentStatusValues = ["pending", "completed", "expired", "canceled"] as const;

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
): Promise<Payment | null> {
    const [row] = await db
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
        .returning();
    return (row as Payment | undefined) ?? null;
}

export async function completePayment(
    db: Database,
    reservationId: string,
    input: { xenditPaymentId: string; rawPayload: string; now: Date },
): Promise<Payment | null> {
    const [row] = await db
        .update(payment)
        .set({
            status: "completed",
            xenditPaymentId: input.xenditPaymentId,
            rawPayload: input.rawPayload,
            updatedAt: input.now,
        })
        .where(and(eq(payment.reservationId, reservationId), eq(payment.status, "pending")))
        .returning();
    return (row as Payment | undefined) ?? null;
}

export async function expirePayment(
    db: Database,
    reservationId: string,
    input: { rawPayload: string; now: Date },
): Promise<Payment | null> {
    const [row] = await db
        .update(payment)
        .set({ status: "expired", rawPayload: input.rawPayload, updatedAt: input.now })
        .where(and(eq(payment.reservationId, reservationId), eq(payment.status, "pending")))
        .returning();
    return (row as Payment | undefined) ?? null;
}

export async function storePaymentWebhookPayload(
    db: Database,
    reservationId: string,
    rawPayload: string,
    now: Date,
): Promise<Payment | null> {
    const [row] = await db
        .update(payment)
        .set({ rawPayload, updatedAt: now })
        .where(and(eq(payment.reservationId, reservationId), isNull(payment.deletedAt)))
        .returning();
    return (row as Payment | undefined) ?? null;
}
