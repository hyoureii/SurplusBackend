import { eq } from "drizzle-orm";
import { applyD1Migrations, env } from "cloudflare:test";
import type { D1Migration } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { createDb } from "@/db/db";
import type { Database } from "@/db/db";
import { createReceipt, listPartnerReceipts, readMyReceipts, summarizePartnerCsr } from "./receipt";
import { distribution } from "@/db/schemas/distribution";
import { listing, listingInsertSchema } from "@/db/schemas/listing";
import { location } from "@/db/schemas/location";
import { receipt } from "@/db/schemas/receipt";
import { reservation } from "@/db/schemas/reservation";
import { user } from "@/db/schemas/user";

beforeAll(async () => {
    const migrations = (env as typeof env & { MIGRATIONS: D1Migration[] }).MIGRATIONS;
    await applyD1Migrations(env.DB, migrations);
});

const NOW = new Date("2026-06-01T10:00:00Z");

async function seedReceiptFixture(db: Database) {
    const partnerId = crypto.randomUUID();
    const consumerId = crypto.randomUUID();
    for (const actor of [
        { id: partnerId, role: "donorPartner" },
        { id: consumerId, role: "verifiedRecipient" },
    ]) {
        await db.insert(user).values({
            id: actor.id,
            name: actor.id,
            email: `${actor.id}@example.com`,
            emailVerified: true,
            role: actor.role,
            createdAt: NOW,
            updatedAt: NOW,
        });
    }
    const locationId = crypto.randomUUID();
    await db.insert(location).values({
        id: locationId,
        userId: partnerId,
        address: "Jl. CSR No. 1",
        lat: -6.0,
        lng: 106.0,
        createdAt: NOW,
    });
    const donationListing = listingInsertSchema.parse({
        id: crypto.randomUUID(),
        partnerId,
        name: "Soup",
        title: "Soup donasi",
        description: "d",
        channel: "donation",
        originalPrice: 25000,
        remainingQty: 5,
        safeUntil: NOW,
        halal: "certified",
        category: "prepared",
        allergens: [],
        hygienist: true,
        imageKey: "listings/soup.jpg",
        createdAt: NOW,
        updatedAt: NOW,
    });
    await db.insert(listing).values(donationListing);
    const donationReservation = {
        id: crypto.randomUUID(),
        orderCode: `DN-${crypto.randomUUID()}`,
        listingId: donationListing.id,
        partnerId,
        consumerId,
        qty: 2,
        totalPrice: 0,
        pickupBy: NOW,
        locationId,
        status: "completed",
        createdAt: NOW,
        updatedAt: NOW,
    };
    await db.insert(reservation).values(donationReservation);
    const donationReceipt = await createReceipt(db, {
        id: crypto.randomUUID(),
        reservationId: donationReservation.id,
        partnerId,
        consumerId,
        orderCode: donationReservation.orderCode,
        title: "Soup donasi",
        qty: 2,
        totalAmount: 0,
        issuedAt: NOW,
        createdAt: NOW,
    });
    return { partnerId, consumerId, donationReceipt, donationListingId: donationListing.id };
}

describe("receipts", () => {
    it("lists own and partner receipts and soft deletes stay hidden", async () => {
        const db = createDb(env.DB);
        const { partnerId, consumerId, donationReceipt } = await seedReceiptFixture(db);

        const mine = await readMyReceipts(db, consumerId);
        expect(mine.items.map((row) => row.id)).toContain(donationReceipt.id);

        const partnerSide = await listPartnerReceipts(db, partnerId);
        expect(partnerSide.total).toBe(1);

        await db.update(receipt).set({ deletedAt: NOW }).where(eq(receipt.id, donationReceipt.id));
        expect((await readMyReceipts(db, consumerId)).total).toBe(0);
        expect((await listPartnerReceipts(db, partnerId)).total).toBe(0);
    });

    it("aggregates CSR numbers from donation receipts and delivered distributions", async () => {
        const db = createDb(env.DB);
        const { partnerId, consumerId, donationListingId } = await seedReceiptFixture(db);
        const deliveredAt = new Date("2026-06-03T08:00:00Z");
        await db.insert(distribution).values([
            {
                id: crypto.randomUUID(),
                listingId: donationListingId,
                partnerId,
                recipientId: consumerId,
                qty: 3,
                status: "delivered",
                deliveredAt,
                createdAt: NOW,
            },
            {
                id: crypto.randomUUID(),
                listingId: donationListingId,
                partnerId,
                recipientId: consumerId,
                qty: 7,
                status: "open",
                createdAt: NOW,
            },
        ]);
        const saleReservationId = crypto.randomUUID();
        await db.insert(reservation).values({
            id: saleReservationId,
            orderCode: `DS-${crypto.randomUUID()}`,
            listingId: donationListingId,
            partnerId,
            consumerId,
            qty: 4,
            totalPrice: 40000,
            pickupBy: NOW,
            locationId: (await db.select().from(reservation).limit(1))[0]!.locationId,
            status: "completed",
            createdAt: NOW,
            updatedAt: NOW,
        });
        await createReceipt(db, {
            id: crypto.randomUUID(),
            reservationId: saleReservationId,
            partnerId,
            consumerId,
            orderCode: `DS-${crypto.randomUUID()}`,
            title: "Sold before conversion",
            qty: 4,
            totalAmount: 40000,
            issuedAt: NOW,
            createdAt: NOW,
        });
        expect(await summarizePartnerCsr(db, partnerId)).toEqual({
            donatedItems: 5,
            completedDistributions: 1,
        });
        expect(
            await summarizePartnerCsr(db, partnerId, {
                start: new Date("2026-06-02T00:00:00Z"),
                end: new Date("2026-06-04T00:00:00Z"),
            }),
        ).toEqual({ donatedItems: 3, completedDistributions: 1 });
        expect(
            await summarizePartnerCsr(db, partnerId, { end: new Date("2026-06-02T00:00:00Z") }),
        ).toEqual({ donatedItems: 2, completedDistributions: 0 });
        expect(await summarizePartnerCsr(db, crypto.randomUUID())).toEqual({
            donatedItems: 0,
            completedDistributions: 0,
        });
    });
});
