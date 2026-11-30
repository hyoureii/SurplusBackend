import { Hono } from "hono";
import { z } from "zod";
import {
    invalidBody,
    invalidQuery,
    pageQuerySchema,
    readJsonBody,
    serializeRow,
} from "@/api/shared";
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
import { parseEnv, type Env } from "@/lib/env";
import { generatePin, hashPin } from "@/lib/pin";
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

export function reservationBody(row: Reservation) {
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
    requireSession,
    requirePermission({ reservation: ["read:me"] }),
    async (c) => {
        const parsed = createReservationSchema.safeParse(await readJsonBody(c));
        if (!parsed.success) {
            return c.json(invalidBody(parsed.error), 400);
        }
        const now = new Date();
        const pickupBy = parsed.data.pickupBy ? new Date(parsed.data.pickupBy) : undefined;
        if (pickupBy && pickupBy <= now) {
            return c.json({ error: "pickupBy must be in the future" }, 400);
        }
        const env = parseEnv(c.env);
        const db = createDb(c.env.DB);
        const user = c.var.user;
        await expireStaleListings(db, now, { id: parsed.data.listingId });
        const target = await readListingById(db, parsed.data.listingId);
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
            qty: parsed.data.qty,
            pickupBy,
            now,
        };
        const audit = reservationAudit(user.id, "reservation.create", { channel });
        if (channel === "discount") {
            const created = await createDiscountReservation(db, input, audit);
            if (!created) {
                return c.json({ error: "Listing unavailable or out of stock" }, 409);
            }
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
        return c.json({ ...reservationBody(created), pin }, 201);
    },
);

reservationRoutes.get(
    "/reservations",
    requireSession,
    requirePermission({ reservation: ["read:me"] }),
    async (c) => {
        const parsed = pageQuerySchema.safeParse(c.req.query());
        if (!parsed.success) {
            return c.json(invalidQuery(parsed.error), 400);
        }
        const env = parseEnv(c.env);
        const db = createDb(c.env.DB);
        await expireStaleReservations(db, new Date(), { consumerId: c.var.user.id });
        const page = await readMyReservations(
            db,
            c.var.user.id,
            parsed.data.page,
            parsed.data.limit,
        );
        return c.json({ ...page, items: page.items.map((item) => reservationListBody(env, item)) });
    },
);

reservationRoutes.get(
    "/reservations/partner",
    requireSession,
    requirePermission({ reservation: ["read:partner"] }),
    async (c) => {
        const parsed = pageQuerySchema.safeParse(c.req.query());
        if (!parsed.success) {
            return c.json(invalidQuery(parsed.error), 400);
        }
        const env = parseEnv(c.env);
        const db = createDb(c.env.DB);
        await expireStaleReservations(db, new Date(), { partnerId: c.var.user.id });
        const page = await listPartnerReservations(
            db,
            c.var.user.id,
            parsed.data.page,
            parsed.data.limit,
        );
        return c.json({ ...page, items: page.items.map((item) => reservationListBody(env, item)) });
    },
);

reservationRoutes.get(
    "/reservations/:id",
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
    requireSession,
    requirePermission({ reservation: ["cancel"] }),
    async (c) => {
        const id = c.req.param("id");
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
            now,
            reservationAudit(c.var.user.id, "reservation.cancel"),
        );
        if (!cancelled) {
            return c.json({ error: "Reservation is not pending or confirmed" }, 409);
        }
        return c.json(reservationBody(cancelled));
    },
);

reservationRoutes.post(
    "/reservations/:id/pin",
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
    requireSession,
    requirePermission({ reservation: ["validate"], pin: ["validate"] }),
    async (c) => {
        const parsed = validateSchema.safeParse(await readJsonBody(c));
        if (!parsed.success) {
            return c.json(invalidBody(parsed.error), 400);
        }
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
        if ((await hashPin(env.PIN_HASH_SECRET, parsed.data.pin)) !== state.pinHash) {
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
        return c.json(reservationBody(completed.reservation));
    },
);

reservationRoutes.post(
    "/reservations/:id/unlock",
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
