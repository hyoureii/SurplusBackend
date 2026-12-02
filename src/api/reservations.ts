import { Hono } from "hono";
import { describeRoute, validator } from "hono-openapi";
import { z } from "zod";
import { errorResponses, jsonResponse, paginated } from "@/api/openapi";
import { pageQuerySchema, serializeRow, validationHook } from "@/api/shared";
import { createDb } from "@/db/db";
import type { AuditEntry } from "@/db/queries/auditlog";
import { expireStaleListings, readListingById } from "@/db/queries/listing";
import { readReservationPinState, rotatePin } from "@/db/queries/pin";
import {
    cancelReservation,
    completeValidatedReservation,
    createDiscountReservation,
    createDonationReservation,
    expireStaleReservations,
    listPartnerReservations,
    readMyReservations,
    readReservationById,
    readReservationDetailById,
    recordFailedPinAttempt,
    unlockReservationPin,
} from "@/db/queries/reservation";
import type { Reservation, ReservationListItem } from "@/db/queries/reservation";
import { listingChannel } from "@/db/schemas/listing";
import { reservationInsertSchema, reservationStatus } from "@/db/schemas/reservation";
import { parseEnv, type Env } from "@/lib/env";
import { generatePin, hashPin } from "@/lib/pin";
import { notifyUser } from "@/lib/push";
import { publicUrl } from "@/lib/storage";
import { hasPermission, requirePermission } from "@/middleware/permission";
import { requireSession, type AuthEnv } from "@/middleware/session";

export const reservationRoutes = new Hono<AuthEnv>();

const createReservationSchema = z.strictObject({
    listingId: z.string().min(1),
    qty: z.number().int().min(1),
    pickupBy: z.iso.datetime({ offset: true }).optional(),
});

const validateSchema = z.strictObject({ pin: z.string().regex(/^\d{6}$/) });

const reservationRowSchema = reservationInsertSchema.extend({
    status: reservationStatus,
    cancelledById: z.string().nullable(),
    paymentId: z.string().nullable(),
    pinId: z.string().nullable(),
    receiptId: z.string().nullable(),
    reviewId: z.string().nullable(),
    pinAttempts: z.number().int(),
    pickupBy: z.iso.datetime(),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
    deletedAt: z.iso.datetime().nullable(),
});

const reservationSchema = reservationRowSchema.meta({ ref: "Reservation" });

const createdReservationSchema = reservationRowSchema.extend({
    pin: z.string().optional().meta({ description: "Plain pin, donation claims only" }),
});

const reservationListItemSchema = reservationRowSchema
    .omit({ updatedAt: true, deletedAt: true })
    .extend({
        listingTitle: z.string(),
        listingImageKey: z.string(),
        listingChannel: z.string(),
        listingImageUrl: z.string().nullable(),
    })
    .meta({ ref: "ReservationListItem" });

const pinResponseSchema = z.object({ pin: z.string() });

function reservationBody(row: Reservation) {
    return serializeRow(row);
}

function reservationListBody(env: Env, row: ReservationListItem) {
    return { ...serializeRow(row), listingImageUrl: publicUrl(env, row.listingImageKey) };
}

function reservationAudit(actorId: string, action: string, metadata?: Record<string, unknown>) {
    return { actorId, action, resource: "reservation", metadata } satisfies AuditEntry;
}

reservationRoutes.post(
    "/reservations",
    describeRoute({
        tags: ["reservations"],
        summary: "Reserve a listing",
        description:
            "Needs `reservation:create:discount` for a discount listing or `reservation:create:donation` for a donation listing, checked after the listing loads. Donation claims carry the plain `pin` once.",
        responses: {
            201: jsonResponse("The created reservation", createdReservationSchema),
            ...errorResponses(400, 401, 403, 404, 409),
        },
    }),
    requireSession,
    requirePermission({ reservation: ["read:me"] }),
    validator("json", createReservationSchema, validationHook),
    async (c) => {
        const body = c.req.valid("json");
        const now = new Date();
        const pickupBy = body.pickupBy ? new Date(body.pickupBy) : undefined;
        if (pickupBy && pickupBy <= now) {
            return c.json({ error: "pickupBy must be in the future" }, 400);
        }
        const env = parseEnv(c.env);
        const db = createDb(c.env.DB);
        const user = c.var.user;
        await expireStaleListings(db, now, { id: body.listingId });
        const target = await readListingById(db, body.listingId);
        if (!target) {
            return c.json({ error: "Not found" }, 404);
        }
        const channel = target.channel === "donation" ? "donation" : "discount";
        const allowed = await hasPermission(c.var.auth, user, {
            reservation: [channel === "donation" ? "create:donation" : "create:discount"],
        });
        if (!allowed) {
            return c.json({ error: "Forbidden" }, 403);
        }
        const input = {
            listingId: target.id,
            consumerId: user.id,
            qty: body.qty,
            pickupBy,
            now,
        };
        const audit = reservationAudit(user.id, "reservation.create", { channel });
        if (channel === "discount") {
            const created = await createDiscountReservation(db, input, audit);
            if (!created) {
                return c.json({ error: "Listing unavailable or out of stock" }, 409);
            }
            await notifyUser(db, c.executionCtx, env, target.partnerId, {
                type: "reservation.created",
                reservationId: created.id,
                listingId: target.id,
                channel: listingChannel.parse(target.channel),
            });
            return c.json(reservationBody(created), 201);
        }
        const pin = generatePin();
        const created = await createDonationReservation(
            db,
            { ...input, pinHash: await hashPin(env.PIN_HASH_SECRET, pin) },
            audit,
        );
        if (!created) {
            return c.json({ error: "Listing unavailable, out of stock or quota exhausted" }, 409);
        }
        await notifyUser(db, c.executionCtx, env, target.partnerId, {
            type: "reservation.created",
            reservationId: created.id,
            listingId: target.id,
            channel: listingChannel.parse(target.channel),
        });
        return c.json({ ...reservationBody(created), pin }, 201);
    },
);

reservationRoutes.get(
    "/reservations",
    describeRoute({
        tags: ["reservations"],
        summary: "List the caller's reservations",
        description:
            "Needs `reservation:read:me`. Returns the caller's own reservations, newest first.",
        responses: {
            200: jsonResponse("A page of reservations", paginated(reservationListItemSchema)),
            ...errorResponses(400, 401, 403),
        },
    }),
    requireSession,
    requirePermission({ reservation: ["read:me"] }),
    validator("query", pageQuerySchema, validationHook),
    async (c) => {
        const query = c.req.valid("query");
        const env = parseEnv(c.env);
        const db = createDb(c.env.DB);
        await expireStaleReservations(db, new Date(), { consumerId: c.var.user.id });
        const page = await readMyReservations(db, c.var.user.id, query.page, query.limit);
        return c.json({ ...page, items: page.items.map((item) => reservationListBody(env, item)) });
    },
);

reservationRoutes.get(
    "/reservations/partner",
    describeRoute({
        tags: ["reservations"],
        summary: "List incoming orders for the partner's listings",
        description:
            "Needs `reservation:read:partner`. Returns reservations on the caller's listings, newest first.",
        responses: {
            200: jsonResponse("A page of reservations", paginated(reservationListItemSchema)),
            ...errorResponses(400, 401, 403),
        },
    }),
    requireSession,
    requirePermission({ reservation: ["read:partner"] }),
    validator("query", pageQuerySchema, validationHook),
    async (c) => {
        const query = c.req.valid("query");
        const env = parseEnv(c.env);
        const db = createDb(c.env.DB);
        await expireStaleReservations(db, new Date(), { partnerId: c.var.user.id });
        const page = await listPartnerReservations(db, c.var.user.id, query.page, query.limit);
        return c.json({ ...page, items: page.items.map((item) => reservationListBody(env, item)) });
    },
);

reservationRoutes.get(
    "/reservations/:id",
    describeRoute({
        tags: ["reservations"],
        summary: "Read one reservation",
        description:
            "Needs `reservation:read:me`. Only the consumer or the owning partner can read it, anyone else gets `404`.",
        responses: {
            200: jsonResponse("The reservation", reservationListItemSchema),
            ...errorResponses(401, 403, 404),
        },
    }),
    requireSession,
    requirePermission({ reservation: ["read:me"] }),
    async (c) => {
        const id = c.req.param("id");
        const env = parseEnv(c.env);
        const db = createDb(c.env.DB);
        await expireStaleReservations(db, new Date(), { id });
        const row = await readReservationDetailById(db, id);
        if (!row || (row.consumerId !== c.var.user.id && row.partnerId !== c.var.user.id)) {
            return c.json({ error: "Not found" }, 404);
        }
        return c.json(reservationListBody(env, row));
    },
);

reservationRoutes.post(
    "/reservations/:id/cancel",
    describeRoute({
        tags: ["reservations"],
        summary: "Cancel a pending or confirmed reservation",
        description:
            "Needs `reservation:cancel`. Only the consumer or the owning partner can cancel. A settled discount order is not refunded.",
        responses: {
            200: jsonResponse("The cancelled reservation", reservationSchema),
            ...errorResponses(401, 403, 404, 409),
        },
    }),
    requireSession,
    requirePermission({ reservation: ["cancel"] }),
    async (c) => {
        const id = c.req.param("id");
        const env = parseEnv(c.env);
        const db = createDb(c.env.DB);
        const now = new Date();
        await expireStaleReservations(db, now, { id });
        const existing = await readReservationById(db, id);
        if (!existing) {
            return c.json({ error: "Not found" }, 404);
        }
        if (existing.consumerId !== c.var.user.id && existing.partnerId !== c.var.user.id) {
            return c.json({ error: "Forbidden" }, 403);
        }
        const cancelled = await cancelReservation(
            db,
            id,
            c.var.user.id,
            now,
            reservationAudit(c.var.user.id, "reservation.cancel"),
        );
        if (!cancelled) {
            return c.json({ error: "Reservation is not pending or confirmed" }, 409);
        }
        const notifiedId =
            existing.consumerId === c.var.user.id ? existing.partnerId : existing.consumerId;
        await notifyUser(db, c.executionCtx, env, notifiedId, {
            type: "reservation.cancelled",
            reservationId: id,
        });
        return c.json(reservationBody(cancelled));
    },
);

reservationRoutes.post(
    "/reservations/:id/pin",
    describeRoute({
        tags: ["reservations"],
        summary: "Issue a fresh pickup pin",
        description:
            "Needs `reservation:read:me`. Only the consumer, on a `confirmed` reservation whose pin is not locked. The plain pin is returned once.",
        responses: {
            200: jsonResponse("The new pin", pinResponseSchema),
            ...errorResponses(401, 403, 404, 409, 423),
        },
    }),
    requireSession,
    requirePermission({ reservation: ["read:me"] }),
    async (c) => {
        const id = c.req.param("id");
        const env = parseEnv(c.env);
        const db = createDb(c.env.DB);
        const now = new Date();
        await expireStaleReservations(db, now, { id });
        const existing = await readReservationById(db, id);
        if (!existing) {
            return c.json({ error: "Not found" }, 404);
        }
        if (existing.consumerId !== c.var.user.id) {
            return c.json({ error: "Forbidden" }, 403);
        }
        if (existing.status !== "confirmed") {
            return c.json({ error: "Reservation is not confirmed" }, 409);
        }
        const state = await readReservationPinState(db, id);
        if (state?.pinLocked) {
            return c.json({ error: "Pin is locked" }, 423);
        }
        const pin = generatePin();
        const rotated = await rotatePin(
            db,
            { reservationId: id, pinHash: await hashPin(env.PIN_HASH_SECRET, pin), now },
            reservationAudit(c.var.user.id, "reservation.pin"),
        );
        if (!rotated) {
            return c.json({ error: "Pin is locked" }, 423);
        }
        return c.json({ pin });
    },
);

reservationRoutes.post(
    "/reservations/:id/validate",
    describeRoute({
        tags: ["reservations"],
        summary: "Validate a pickup pin and complete the reservation",
        description:
            "Needs `reservation:validate` and `pin:validate`. Only the owning partner. A wrong pin returns `409` with `attempts`, and the pin locks at the attempt cap.",
        responses: {
            200: jsonResponse("The completed reservation", reservationSchema),
            ...errorResponses(400, 401, 403, 404, 409, 423),
        },
    }),
    requireSession,
    requirePermission({ reservation: ["validate"], pin: ["validate"] }),
    validator("json", validateSchema, validationHook),
    async (c) => {
        const { pin } = c.req.valid("json");
        const id = c.req.param("id");
        const env = parseEnv(c.env);
        const db = createDb(c.env.DB);
        const now = new Date();
        await expireStaleReservations(db, now, { id });
        const state = await readReservationPinState(db, id);
        if (!state) {
            return c.json({ error: "Not found" }, 404);
        }
        if (state.partnerId !== c.var.user.id) {
            return c.json({ error: "Forbidden" }, 403);
        }
        if (state.status !== "confirmed" || state.pinHash === null) {
            return c.json({ error: "Reservation is not confirmed" }, 409);
        }
        if (state.pinLocked) {
            return c.json({ error: "Pin is locked" }, 423);
        }
        if ((await hashPin(env.PIN_HASH_SECRET, pin)) !== state.pinHash) {
            const attempt = await recordFailedPinAttempt(
                db,
                id,
                now,
                reservationAudit(c.var.user.id, "reservation.validate", { result: "wrong" }),
            );
            if (!attempt || attempt.locked) {
                return c.json({ error: "Pin is locked" }, 423);
            }
            return c.json({ error: "Wrong pin", attempts: attempt.attempts }, 409);
        }
        const completed = await completeValidatedReservation(
            db,
            id,
            now,
            reservationAudit(c.var.user.id, "reservation.validate", { result: "completed" }),
        );
        if (!completed) {
            return c.json({ error: "Reservation is not confirmed" }, 409);
        }
        await notifyUser(db, c.executionCtx, env, completed.reservation.consumerId, {
            type: "reservation.completed",
            reservationId: id,
        });
        return c.json(reservationBody(completed.reservation));
    },
);

reservationRoutes.post(
    "/reservations/:id/unlock",
    describeRoute({
        tags: ["reservations"],
        summary: "Unlock a locked pin",
        description:
            "Needs `reservation:unlock` (admin). Resets the pin attempts and clears the lock.",
        responses: {
            200: jsonResponse("The unlocked reservation", reservationSchema),
            ...errorResponses(401, 403, 404),
        },
    }),
    requireSession,
    requirePermission({ reservation: ["unlock"] }),
    async (c) => {
        const id = c.req.param("id");
        const db = createDb(c.env.DB);
        const unlocked = await unlockReservationPin(
            db,
            id,
            new Date(),
            reservationAudit(c.var.user.id, "reservation.unlock"),
        );
        if (!unlocked) {
            return c.json({ error: "Not found" }, 404);
        }
        return c.json(reservationBody(unlocked));
    },
);
