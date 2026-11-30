import { applyD1Migrations, env } from "cloudflare:test";
import type { D1Migration } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createDb } from "@/db/db";
import type { Database } from "@/db/db";
import {
    completePaymentSession,
    expirePaymentSession,
    readPaymentByReservation,
    storePaymentWebhookPayload,
    upsertPaymentSession,
} from "./payment";
import { readPinByReservationId } from "./pin";
import { auditlog } from "@/db/schemas/auditlog";
import { listing, listingInsertSchema } from "@/db/schemas/listing";
import { location } from "@/db/schemas/location";
import { reservation } from "@/db/schemas/reservation";
import { user } from "@/db/schemas/user";

beforeAll(async () => {
    const migrations = (env as typeof env & { MIGRATIONS: D1Migration[] }).MIGRATIONS;
    await applyD1Migrations(env.DB, migrations);
});

const NOW = new Date("2026-06-01T10:00:00Z");

async function seedReservation(db: Database) {
    const partnerId = crypto.randomUUID();
    const consumerId = crypto.randomUUID();
    for (const actor of [partnerId, consumerId]) {
        await db.insert(user).values({
            id: actor,
            name: actor,
            email: `${actor}@example.com`,
            emailVerified: true,
            createdAt: NOW,
            updatedAt: NOW,
        });
    }
    const locationId = crypto.randomUUID();
    await db.insert(location).values({
        id: locationId,
        userId: partnerId,
        address: "Jl. Bayar 1",
        lat: -6.2,
        lng: 106.8,
        createdAt: NOW,
    });
    const listingValues = listingInsertSchema.parse({
        id: crypto.randomUUID(),
        partnerId,
        name: "Nasi",
        title: "Nasi bayar",
        description: "d",
        channel: "discount",
        originalPrice: 30000,
        discountedPrice: 10000,
        remainingQty: 5,
        safeUntil: NOW,
        halal: "certified",
        category: "prepared",
        allergens: [],
        hygienist: true,
        imageKey: "k",
        createdAt: NOW,
        updatedAt: NOW,
    });
    await db.insert(listing).values(listingValues);
    const reservationId = crypto.randomUUID();
    await db.insert(reservation).values({
        id: reservationId,
        orderCode: `DS-${crypto.randomUUID().slice(0, 4)}`,
        listingId: listingValues.id,
        partnerId,
        consumerId,
        qty: 2,
        totalPrice: 20000,
        pickupBy: NOW,
        locationId,
        status: "pending",
        createdAt: NOW,
        updatedAt: NOW,
    });
    return { reservationId, consumerId, listingId: listingValues.id };
}

function audit(actorId: string, action: string) {
    return { actorId, action, resource: "reservation", metadata: { source: "xendit" } };
}

async function auditActions(db: Database, reservationId: string) {
    const rows = await db
        .select({ action: auditlog.action })
        .from(auditlog)
        .where(eq(auditlog.resourceId, reservationId));
    return rows.map((row) => row.action).sort();
}

async function readReservation(db: Database, reservationId: string) {
    const [row] = await db.select().from(reservation).where(eq(reservation.id, reservationId));
    return row;
}

describe("payments", () => {
    it("keeps one row per reservation across session retries and links it", async () => {
        const db = createDb(env.DB);
        const { reservationId, consumerId } = await seedReservation(db);
        const first = await upsertPaymentSession(
            db,
            {
                reservationId,
                xenditSessionId: `session-${crypto.randomUUID()}`,
                grossAmount: 20000,
                now: NOW,
            },
            audit(consumerId, "payment.create"),
        );
        expect(first).toMatchObject({ status: "pending" });

        const retried = await upsertPaymentSession(
            db,
            {
                reservationId,
                xenditSessionId: `session-${crypto.randomUUID()}`,
                grossAmount: 20000,
                now: NOW,
            },
            audit(consumerId, "payment.create"),
        );
        expect(retried?.id).toBe(first?.id);
        expect((await readPaymentByReservation(db, reservationId))?.status).toBe("pending");
        expect((await readReservation(db, reservationId))?.paymentId).toBe(first?.id);
        expect(await auditActions(db, reservationId)).toEqual(["payment.create", "payment.create"]);
    });

    it("completes once: payment, reservation and pin in one batch", async () => {
        const db = createDb(env.DB);
        const { reservationId, consumerId } = await seedReservation(db);
        const session = `session-${crypto.randomUUID()}`;
        await upsertPaymentSession(
            db,
            { reservationId, xenditSessionId: session, grossAmount: 20000, now: NOW },
            audit(consumerId, "payment.create"),
        );
        const input = {
            reservationId,
            xenditSessionId: session,
            xenditPaymentId: "pay-1",
            rawPayload: "{}",
            pinHash: "hash",
            now: NOW,
        };
        const completed = await completePaymentSession(
            db,
            input,
            audit(consumerId, "payment.complete"),
        );
        expect(completed).toMatchObject({ status: "completed", xenditPaymentId: "pay-1" });
        const confirmed = await readReservation(db, reservationId);
        expect(confirmed?.status).toBe("confirmed");
        expect((await readPinByReservationId(db, reservationId))?.id).toBe(confirmed?.pinId);

        expect(
            await completePaymentSession(
                db,
                { ...input, xenditPaymentId: "pay-2" },
                audit(consumerId, "payment.complete"),
            ),
        ).toBeNull();
        expect(
            await expirePaymentSession(
                db,
                { reservationId, xenditSessionId: session, rawPayload: "x", now: NOW },
                audit(consumerId, "payment.expire"),
            ),
        ).toBeNull();
        expect((await readReservation(db, reservationId))?.status).toBe("confirmed");
        expect(await auditActions(db, reservationId)).toEqual([
            "payment.complete",
            "payment.create",
        ]);
    });

    it("ignores a stale session id", async () => {
        const db = createDb(env.DB);
        const { reservationId, consumerId } = await seedReservation(db);
        await upsertPaymentSession(
            db,
            {
                reservationId,
                xenditSessionId: `session-${crypto.randomUUID()}`,
                grossAmount: 20000,
                now: NOW,
            },
            audit(consumerId, "payment.create"),
        );
        expect(
            await completePaymentSession(
                db,
                {
                    reservationId,
                    xenditSessionId: "stale",
                    xenditPaymentId: "pay-1",
                    rawPayload: "{}",
                    pinHash: "hash",
                    now: NOW,
                },
                audit(consumerId, "payment.complete"),
            ),
        ).toBeNull();
        expect((await readReservation(db, reservationId))?.status).toBe("pending");
        expect(await readPinByReservationId(db, reservationId)).toBeNull();
    });

    it("expires once, expiring the pending reservation and restoring stock", async () => {
        const db = createDb(env.DB);
        const { reservationId, consumerId, listingId } = await seedReservation(db);
        const session = `session-${crypto.randomUUID()}`;
        await upsertPaymentSession(
            db,
            { reservationId, xenditSessionId: session, grossAmount: 20000, now: NOW },
            audit(consumerId, "payment.create"),
        );
        const input = { reservationId, xenditSessionId: session, rawPayload: "e", now: NOW };
        expect(
            (await expirePaymentSession(db, input, audit(consumerId, "payment.expire")))?.status,
        ).toBe("expired");
        expect((await readReservation(db, reservationId))?.status).toBe("expired");
        const [row] = await db.select().from(listing).where(eq(listing.id, listingId));
        expect(row?.remainingQty).toBe(7);
        expect(
            await expirePaymentSession(db, input, audit(consumerId, "payment.expire")),
        ).toBeNull();
        const [again] = await db.select().from(listing).where(eq(listing.id, listingId));
        expect(again?.remainingQty).toBe(7);
        expect(await auditActions(db, reservationId)).toEqual(["payment.create", "payment.expire"]);
    });

    it("stores webhook payloads", async () => {
        const db = createDb(env.DB);
        const { reservationId, consumerId } = await seedReservation(db);
        await upsertPaymentSession(
            db,
            {
                reservationId,
                xenditSessionId: `session-${crypto.randomUUID()}`,
                grossAmount: 20000,
                now: NOW,
            },
            audit(consumerId, "payment.create"),
        );
        expect((await storePaymentWebhookPayload(db, reservationId, "{}", NOW))?.rawPayload).toBe(
            "{}",
        );
    });
});
