import { applyD1Migrations, env } from "cloudflare:test";
import type { D1Migration } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { createDb } from "@/db/db";
import type { Database } from "@/db/db";
import {
    completePayment,
    expirePayment,
    readPaymentByReservation,
    storePaymentWebhookPayload,
    upsertPaymentSession,
} from "./payment";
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
    return reservationId;
}

describe("payments", () => {
    it("keeps one row per reservation across session retries", async () => {
        const db = createDb(env.DB);
        const reservationId = await seedReservation(db);
        const first = await upsertPaymentSession(db, {
            reservationId,
            xenditSessionId: `session-${crypto.randomUUID()}`,
            grossAmount: 20000,
            now: NOW,
        });
        expect(first).toMatchObject({ status: "pending" });

        const retried = await upsertPaymentSession(db, {
            reservationId,
            xenditSessionId: `session-${crypto.randomUUID()}`,
            grossAmount: 20000,
            now: NOW,
        });
        expect(retried?.id).toBe(first?.id);
        expect((await readPaymentByReservation(db, reservationId))?.status).toBe("pending");
    });

    it("transitions status once and stores webhook payloads", async () => {
        const db = createDb(env.DB);
        const reservationId = await seedReservation(db);
        const session = `session-${crypto.randomUUID()}`;
        await upsertPaymentSession(db, {
            reservationId,
            xenditSessionId: session,
            grossAmount: 20000,
            now: NOW,
        });

        expect((await storePaymentWebhookPayload(db, reservationId, "{}", NOW))?.rawPayload).toBe(
            "{}",
        );

        const completed = await completePayment(db, reservationId, {
            xenditPaymentId: "pay-1",
            rawPayload: '{"event":"payment_session.completed"}',
            now: NOW,
        });
        expect(completed).toMatchObject({ status: "completed", xenditPaymentId: "pay-1" });

        const duplicate = await completePayment(db, reservationId, {
            xenditPaymentId: "pay-2",
            rawPayload: "dup",
            now: NOW,
        });
        expect(duplicate).toBeNull();

        expect(await expirePayment(db, reservationId, { rawPayload: "x", now: NOW })).toBeNull();

        const expiredReservationId = await seedReservation(db);
        await upsertPaymentSession(db, {
            reservationId: expiredReservationId,
            xenditSessionId: `session-${crypto.randomUUID()}`,
            grossAmount: 1000,
            now: NOW,
        });
        expect(
            (await expirePayment(db, expiredReservationId, { rawPayload: "e", now: NOW }))?.status,
        ).toBe("expired");
    });
});
