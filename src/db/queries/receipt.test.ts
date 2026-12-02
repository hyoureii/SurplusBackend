import { eq } from "drizzle-orm";
import { applyD1Migrations, env } from "cloudflare:test";
import type { D1Migration } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { createDb } from "@/db/db";
import type { Database } from "@/db/db";
import {
    createReceipt,
    listPartnerReceipts,
    readMyReceipts,
    summarizeConsumerLeaderboard,
    summarizePartnerLeaderboard,
    summarizePartnerCsr,
} from "./receipt";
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

const JUNE = { start: new Date("2026-06-01T00:00:00Z"), end: new Date("2026-07-01T00:00:00Z") };

async function seedBoardUser(db: Database, role: string, image: string | null = null) {
    const id = crypto.randomUUID();
    await db.insert(user).values({
        id,
        name: id,
        email: `${id}@example.com`,
        emailVerified: true,
        role,
        image,
        createdAt: NOW,
        updatedAt: NOW,
    });
    return id;
}

async function seedBoardPartner(db: Database, image: string | null = null) {
    const partnerId = await seedBoardUser(db, "donorPartner", image);
    const locationId = crypto.randomUUID();
    await db.insert(location).values({
        id: locationId,
        userId: partnerId,
        address: "Jl. Board No. 1",
        lat: -6.0,
        lng: 106.0,
        createdAt: NOW,
    });
    const listingValues = listingInsertSchema.parse({
        id: crypto.randomUUID(),
        partnerId,
        name: "Board",
        title: "Board donasi",
        description: "d",
        channel: "donation",
        originalPrice: 25000,
        remainingQty: 5,
        safeUntil: NOW,
        halal: "certified",
        category: "prepared",
        allergens: [],
        hygienist: true,
        imageKey: "listings/board.jpg",
        createdAt: NOW,
        updatedAt: NOW,
    });
    await db.insert(listing).values(listingValues);
    return { partnerId, listingId: listingValues.id, locationId };
}

async function seedBoardReceipt(
    db: Database,
    values: {
        listingId: string;
        locationId: string;
        partnerId: string;
        consumerId: string;
        orderCode: string;
        qty: number;
        issuedAt: Date;
        deletedAt?: Date;
    },
) {
    const reservationRow = {
        id: crypto.randomUUID(),
        orderCode: values.orderCode,
        listingId: values.listingId,
        partnerId: values.partnerId,
        consumerId: values.consumerId,
        qty: values.qty,
        totalPrice: 0,
        pickupBy: NOW,
        locationId: values.locationId,
        status: "completed",
        createdAt: NOW,
        updatedAt: NOW,
    };
    await db.insert(reservation).values(reservationRow);
    await createReceipt(db, {
        id: crypto.randomUUID(),
        reservationId: reservationRow.id,
        partnerId: values.partnerId,
        consumerId: values.consumerId,
        orderCode: values.orderCode,
        title: "Board receipt",
        qty: values.qty,
        totalAmount: 0,
        issuedAt: values.issuedAt,
        createdAt: NOW,
        deletedAt: values.deletedAt,
    });
}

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

    it("summarizes the partner leaderboard over the given window", async () => {
        const db = createDb(env.DB);
        const partnerA = await seedBoardPartner(db);
        const partnerB = await seedBoardPartner(db, "https://storage.example.com/b.jpg");
        const partnerGone = await seedBoardPartner(db);
        const consumerId = await seedBoardUser(db, "verifiedRecipient");
        const receipt = (
            partner: { partnerId: string; listingId: string; locationId: string },
            orderCode: string,
            qty: number,
            issuedAt: Date,
            deletedAt?: Date,
        ) =>
            seedBoardReceipt(db, {
                listingId: partner.listingId,
                locationId: partner.locationId,
                partnerId: partner.partnerId,
                consumerId,
                orderCode,
                qty,
                issuedAt,
                deletedAt,
            });
        await receipt(partnerA, `DS-${crypto.randomUUID()}`, 4, new Date("2026-06-05T00:00:00Z"));
        await receipt(partnerA, `DN-${crypto.randomUUID()}`, 2, new Date("2026-06-06T00:00:00Z"));
        await db.insert(distribution).values({
            id: crypto.randomUUID(),
            listingId: partnerA.listingId,
            partnerId: partnerA.partnerId,
            recipientId: consumerId,
            qty: 3,
            status: "delivered",
            deliveredAt: new Date("2026-06-07T00:00:00Z"),
            createdAt: NOW,
        });
        await receipt(partnerB, `DS-${crypto.randomUUID()}`, 9, new Date("2026-06-05T00:00:00Z"));
        await receipt(partnerB, `DN-${crypto.randomUUID()}`, 1, new Date("2026-06-05T00:00:00Z"));
        const partnerDonateOnly = await seedBoardPartner(db);
        await db.insert(distribution).values({
            id: crypto.randomUUID(),
            listingId: partnerDonateOnly.listingId,
            partnerId: partnerDonateOnly.partnerId,
            recipientId: consumerId,
            qty: 6,
            status: "delivered",
            deliveredAt: new Date("2026-06-08T00:00:00Z"),
            createdAt: NOW,
        });
        await receipt(
            partnerB,
            `DS-${crypto.randomUUID()}`,
            100,
            new Date("2026-06-05T00:00:00Z"),
            NOW,
        );
        await receipt(partnerA, `DS-${crypto.randomUUID()}`, 50, new Date("2026-05-31T23:59:59Z"));
        await receipt(partnerB, `DN-${crypto.randomUUID()}`, 50, new Date("2026-07-01T00:00:00Z"));
        await receipt(
            partnerGone,
            `DS-${crypto.randomUUID()}`,
            100,
            new Date("2026-06-05T00:00:00Z"),
        );
        await db.update(user).set({ deletedAt: NOW }).where(eq(user.id, partnerGone.partnerId));

        const rows = await summarizePartnerLeaderboard(db, JUNE);
        const byId = new Map(rows.map((row) => [row.partnerId, row]));
        expect(byId.get(partnerA.partnerId)).toEqual({
            partnerId: partnerA.partnerId,
            name: partnerA.partnerId,
            imageUrl: null,
            soldItems: 4,
            donatedItems: 5,
            totalItems: 9,
        });
        expect(byId.get(partnerB.partnerId)).toEqual({
            partnerId: partnerB.partnerId,
            name: partnerB.partnerId,
            imageUrl: "https://storage.example.com/b.jpg",
            soldItems: 9,
            donatedItems: 1,
            totalItems: 10,
        });
        expect(byId.get(partnerDonateOnly.partnerId)).toEqual({
            partnerId: partnerDonateOnly.partnerId,
            name: partnerDonateOnly.partnerId,
            imageUrl: null,
            soldItems: 0,
            donatedItems: 6,
            totalItems: 6,
        });
        expect(byId.has(partnerGone.partnerId)).toBe(false);
        expect(rows[0]?.partnerId).toBe(partnerB.partnerId);
    });

    it("summarizes the consumer leaderboard over the given window", async () => {
        const db = createDb(env.DB);
        const partner = await seedBoardPartner(db);
        const consumerA = await seedBoardUser(db, "verifiedRecipient");
        const consumerB = await seedBoardUser(
            db,
            "verifiedRecipient",
            "https://storage.example.com/c.jpg",
        );
        const consumerGone = await seedBoardUser(db, "verifiedRecipient");
        const receipt = (consumerId: string, orderCode: string, qty: number, issuedAt: Date) =>
            seedBoardReceipt(db, {
                listingId: partner.listingId,
                locationId: partner.locationId,
                partnerId: partner.partnerId,
                consumerId,
                orderCode,
                qty,
                issuedAt,
            });
        await receipt(consumerA, `DS-${crypto.randomUUID()}`, 3, new Date("2026-06-05T00:00:00Z"));
        await receipt(consumerA, `DN-${crypto.randomUUID()}`, 5, new Date("2026-06-06T00:00:00Z"));
        await receipt(consumerB, `DS-${crypto.randomUUID()}`, 3, new Date("2026-06-05T00:00:00Z"));
        await receipt(consumerB, `DS-${crypto.randomUUID()}`, 50, new Date("2026-05-31T23:59:59Z"));
        await receipt(
            consumerGone,
            `DS-${crypto.randomUUID()}`,
            100,
            new Date("2026-06-05T00:00:00Z"),
        );
        await db.update(user).set({ deletedAt: NOW }).where(eq(user.id, consumerGone));

        const rows = await summarizeConsumerLeaderboard(db, JUNE);
        const byId = new Map(rows.map((row) => [row.consumerId, row]));
        expect(byId.get(consumerA)).toEqual({
            consumerId: consumerA,
            name: consumerA,
            imageUrl: null,
            boughtItems: 3,
        });
        expect(byId.get(consumerB)).toEqual({
            consumerId: consumerB,
            name: consumerB,
            imageUrl: "https://storage.example.com/c.jpg",
            boughtItems: 3,
        });
        expect(byId.has(consumerGone)).toBe(false);
        const pair = rows.filter((row) => [consumerA, consumerB].includes(row.consumerId));
        expect(pair.map((row) => row.consumerId)).toEqual([consumerA, consumerB].sort());
    });
});
