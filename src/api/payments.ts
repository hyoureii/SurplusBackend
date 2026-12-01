import { Hono } from "hono";
import { createMiddleware } from "hono/factory";
import { describeRoute, validator } from "hono-openapi";
import { z } from "zod";
import { errorResponses, jsonResponse } from "@/api/openapi";
import { validationHook } from "@/api/shared";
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
import { notifyUser } from "@/lib/push";
import { XenditError, createPaymentSession, paymentSessionWebhookSchema } from "@/lib/xendit";
import { requirePermission } from "@/middleware/permission";
import { requireSession, type AuthEnv } from "@/middleware/session";

export const paymentRoutes = new Hono<AuthEnv>();

const paymentSessionResponseSchema = z.object({
    paymentUrl: z.string(),
    expiresAt: z.iso.datetime(),
});

const webhookAckSchema = z.object({ received: z.literal(true) });

const requireCallbackToken = createMiddleware<AuthEnv>(async (c, next) => {
    if (c.req.header("x-callback-token") !== parseEnv(c.env).XENDIT_WEBHOOK_TOKEN) {
        return c.json({ error: "Forbidden" }, 403);
    }
    await next();
});

function webhookAudit(actorId: string, action: string): AuditEntry {
    return { actorId, action, resource: "reservation", metadata: { source: "xendit" } };
}

paymentRoutes.post(
    "/reservations/:id/pay",
    describeRoute({
        tags: ["payments"],
        summary: "Create a Xendit payment session for a pending discount order",
        description:
            "Needs `reservation:create:discount`. Only the reservation's consumer. Returns the hosted checkout URL for the webview, and a retry after expiry replaces the session.",
        responses: {
            200: jsonResponse("The payment session", paymentSessionResponseSchema),
            ...errorResponses(401, 403, 404, 409, 502),
        },
    }),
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

paymentRoutes.post(
    "/payments/webhook",
    describeRoute({
        tags: ["payments"],
        summary: "Receive a Xendit payment session event",
        description:
            "Public, called by Xendit with the dashboard callback token in `x-callback-token`. Handles `payment_session.completed` and `payment_session.expired`. Events that do not match the reservation, amount or current session are acknowledged and change nothing.",
        security: [],
        parameters: [
            { name: "x-callback-token", in: "header", required: true, schema: { type: "string" } },
        ],
        responses: {
            200: jsonResponse("Event acknowledged", webhookAckSchema),
            ...errorResponses(400, 403),
        },
    }),
    requireCallbackToken,
    validator("json", paymentSessionWebhookSchema, validationHook),
    async (c) => {
        const event = c.req.valid("json");
        const env = parseEnv(c.env);
        const db = createDb(c.env.DB);
        const now = new Date();
        const rawPayload = JSON.stringify(await c.req.json());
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
            const completed = await completePaymentSession(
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
            if (completed) {
                await notifyUser(db, c.executionCtx, env, target.consumerId, {
                    type: "payment.confirmed",
                    reservationId: target.id,
                });
            }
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
    },
);
