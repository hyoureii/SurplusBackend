import { Hono } from "hono";
import { invalidBody, readJsonBody } from "@/api/shared";
import { createDb } from "@/db/db";
import type { AuditEntry } from "@/db/queries/auditlog";
import {
    completePaymentSession,
    expirePaymentSession,
    readPaymentByReservation,
    upsertPaymentSession,
} from "@/db/queries/payment";
import { readListingById } from "@/db/queries/listing";
import {
    expireStaleReservations,
    readReservationById,
    readReservationByOrderCode,
} from "@/db/queries/reservation";
import { parseEnv } from "@/lib/env";
import { generatePin, hashPin } from "@/lib/pin";
import { XenditError, createPaymentSession, paymentSessionWebhookSchema } from "@/lib/xendit";
import { requirePermission } from "@/middleware/permission";
import { requireSession, type AuthEnv } from "@/middleware/session";

export const paymentRoutes = new Hono<AuthEnv>();

function webhookAudit(actorId: string, action: string): AuditEntry {
    return { actorId, action, resource: "reservation", metadata: { source: "xendit" } };
}

paymentRoutes.post(
    "/reservations/:id/pay",
    requireSession,
    requirePermission({ reservation: ["create:discount"] }),
    async (c) => {
        const id = c.req.param("id");
        const env = parseEnv(c.env);
        const db = createDb(c.env.DB);
        const now = new Date();
        await expireStaleReservations(db, now, { id });
        const target = await readReservationById(db, id);
        if (!target) {
            return c.json({ error: "Not found" }, 404);
        }
        if (target.consumerId !== c.var.user.id) {
            return c.json({ error: "Forbidden" }, 403);
        }
        const listing = await readListingById(db, target.listingId);
        if (target.status !== "pending" || listing?.channel !== "discount") {
            return c.json({ error: "Reservation is not a pending discount order" }, 409);
        }
        let session;
        try {
            session = await createPaymentSession(env, {
                referenceId: target.orderCode,
                reservationId: target.id,
                amount: target.totalPrice,
            });
        } catch (error) {
            if (error instanceof XenditError) {
                return c.json({ error: "Payment gateway rejected the session" }, 502);
            }
            throw error;
        }
        await upsertPaymentSession(
            db,
            {
                reservationId: target.id,
                xenditSessionId: session.sessionId,
                grossAmount: target.totalPrice,
                now,
            },
            {
                actorId: c.var.user.id,
                action: "payment.create",
                resource: "reservation",
                metadata: { sessionId: session.sessionId },
            },
        );
        return c.json({
            paymentUrl: session.paymentUrl,
            expiresAt: session.expiresAt.toISOString(),
        });
    },
);

paymentRoutes.post("/payments/webhook", async (c) => {
    const env = parseEnv(c.env);
    if (c.req.header("x-callback-token") !== env.XENDIT_WEBHOOK_TOKEN) {
        return c.json({ error: "Forbidden" }, 403);
    }
    const raw = await readJsonBody(c);
    const parsed = paymentSessionWebhookSchema.safeParse(raw);
    if (!parsed.success) {
        return c.json(invalidBody(parsed.error), 400);
    }
    const event = parsed.data;
    const db = createDb(c.env.DB);
    const now = new Date();
    const rawPayload = JSON.stringify(raw);
    const target = await readReservationByOrderCode(db, event.data.reference_id);
    if (!target || event.data.amount !== target.totalPrice) {
        return c.json({ received: true });
    }
    const existing = await readPaymentByReservation(db, target.id);
    if (!existing || existing.xenditSessionId !== event.data.payment_session_id) {
        return c.json({ received: true });
    }
    if (event.event === "payment_session.completed") {
        const pin = generatePin();
        await completePaymentSession(
            db,
            {
                reservationId: target.id,
                xenditSessionId: event.data.payment_session_id,
                xenditPaymentId: event.data.payment_id,
                rawPayload,
                pinHash: await hashPin(env.PIN_HASH_SECRET, pin),
                now,
            },
            webhookAudit(target.consumerId, "payment.complete"),
        );
        return c.json({ received: true });
    }
    await expirePaymentSession(
        db,
        {
            reservationId: target.id,
            xenditSessionId: event.data.payment_session_id,
            rawPayload,
            now,
        },
        webhookAudit(target.consumerId, "payment.expire"),
    );
    return c.json({ received: true });
});
