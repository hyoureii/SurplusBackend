import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import type { RoleName } from "@/lib/access-control";
import { distribution } from "@/db/schemas/distribution";
import { listing, listingInsertSchema } from "@/db/schemas/listing";
import { location } from "@/db/schemas/location";
import { receipt } from "@/db/schemas/receipt";
import { reservation } from "@/db/schemas/reservation";
import { user } from "@/db/schemas/user";
import { applyMigrations, auditBy, call, seedActor, testDb } from "./testing";

beforeAll(applyMigrations);

const HOUR = 60 * 60 * 1000;

const monthStart = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), 1));
const monthEnd = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() + 1, 1));
const IN_MONTH = new Date(monthStart.getTime() + HOUR);
const PREV_MONTH = new Date(monthStart.getTime() - HOUR);
const NEXT_MONTH = new Date(monthEnd.getTime() + HOUR);

type PartnerItem = {
    rank: number;
    partnerId: string;
    name: string;
    imageUrl: string | null;
    soldItems: number;
    donatedItems: number;
    totalItems: number;
};

type VolunteerItem = {
    rank: number;
    volunteerId: string;
    name: string;
    imageUrl: string | null;
    deliveredItems: number;
};

type ConsumerItem = {
    rank: number;
    consumerId: string;
    name: string;
    imageUrl: string | null;
    boughtItems: number;
};

async function seedBoardUser(role: RoleName, image: string | null = null) {
    const id = crypto.randomUUID();
    const now = new Date();
    await testDb()
        .insert(user)
        .values({
            id,
            name: id,
            email: `${id}@example.com`,
            emailVerified: true,
            role,
            image,
            createdAt: now,
            updatedAt: now,
        });
    return id;
}

async function seedBoardPartner(image: string | null = null) {
    const partnerId = await seedBoardUser("donorPartner", image);
    const now = new Date();
    const locationId = crypto.randomUUID();
    await testDb().insert(location).values({
        id: locationId,
        userId: partnerId,
        address: "Jl. Board No. 1",
        lat: -6.2,
        lng: 106.8,
        createdAt: now,
    });
    const listingValues = listingInsertSchema.parse({
        id: crypto.randomUUID(),
        partnerId,
        name: "Board",
        title: `Board ${crypto.randomUUID().slice(0, 6)}`,
        description: "d",
        channel: "donation",
        originalPrice: 25000,
        remainingQty: 5,
        safeUntil: now,
        halal: "certified",
        category: "prepared",
        allergens: [],
        hygienist: true,
        imageKey: "listings/board.jpg",
        createdAt: now,
        updatedAt: now,
    });
    await testDb().insert(listing).values(listingValues);
    return { partnerId, listingId: listingValues.id, locationId };
}

async function seedReceiptRow(values: {
    listingId: string;
    locationId: string;
    partnerId: string;
    consumerId: string;
    orderCode: string;
    qty: number;
    issuedAt: Date;
    deletedAt?: Date;
}) {
    const now = new Date();
    const reservationRow = {
        id: crypto.randomUUID(),
        orderCode: values.orderCode,
        listingId: values.listingId,
        partnerId: values.partnerId,
        consumerId: values.consumerId,
        qty: values.qty,
        totalPrice: 0,
        pickupBy: now,
        locationId: values.locationId,
        status: "completed",
        createdAt: now,
        updatedAt: now,
    };
    await testDb().insert(reservation).values(reservationRow);
    await testDb().insert(receipt).values({
        id: crypto.randomUUID(),
        reservationId: reservationRow.id,
        partnerId: values.partnerId,
        consumerId: values.consumerId,
        orderCode: values.orderCode,
        title: "Board receipt",
        qty: values.qty,
        totalAmount: 0,
        issuedAt: values.issuedAt,
        createdAt: now,
        deletedAt: values.deletedAt,
    });
}

async function seedDistributionRow(values: {
    listingId: string;
    partnerId: string;
    recipientId: string;
    volunteerId: string | null;
    qty: number;
    status: string;
    deliveredAt?: Date;
    deletedAt?: Date;
}) {
    await testDb().insert(distribution).values({
        id: crypto.randomUUID(),
        listingId: values.listingId,
        partnerId: values.partnerId,
        recipientId: values.recipientId,
        volunteerId: values.volunteerId,
        qty: values.qty,
        status: values.status,
        deliveredAt: values.deliveredAt,
        createdAt: new Date(),
        deletedAt: values.deletedAt,
    });
}

describe("GET /leaderboards/partners", () => {
    it("ranks partners by items moved for the current month", async () => {
        const partnerA = await seedBoardPartner();
        const partnerB = await seedBoardPartner("https://storage.example.com/b.jpg");
        const partnerGone = await seedBoardPartner();
        const partnerDonateOnly = await seedBoardPartner();
        const consumerId = await seedBoardUser("verifiedRecipient");
        const receipt = (
            partner: { partnerId: string; listingId: string; locationId: string },
            orderCode: string,
            qty: number,
            issuedAt: Date,
        ) =>
            seedReceiptRow({
                listingId: partner.listingId,
                locationId: partner.locationId,
                partnerId: partner.partnerId,
                consumerId,
                orderCode,
                qty,
                issuedAt,
            });
        await receipt(partnerA, `DS-${crypto.randomUUID()}`, 4, IN_MONTH);
        await receipt(partnerA, `DN-${crypto.randomUUID()}`, 2, IN_MONTH);
        await seedDistributionRow({
            listingId: partnerA.listingId,
            partnerId: partnerA.partnerId,
            recipientId: consumerId,
            volunteerId: null,
            qty: 3,
            status: "delivered",
            deliveredAt: IN_MONTH,
        });
        await receipt(partnerB, `DS-${crypto.randomUUID()}`, 10, IN_MONTH);
        await receipt(partnerGone, `DS-${crypto.randomUUID()}`, 100, IN_MONTH);
        await seedDistributionRow({
            listingId: partnerDonateOnly.listingId,
            partnerId: partnerDonateOnly.partnerId,
            recipientId: consumerId,
            volunteerId: null,
            qty: 6,
            status: "delivered",
            deliveredAt: IN_MONTH,
        });
        await receipt(partnerA, `DS-${crypto.randomUUID()}`, 50, PREV_MONTH);
        await receipt(partnerB, `DN-${crypto.randomUUID()}`, 50, NEXT_MONTH);
        await testDb()
            .update(user)
            .set({ deletedAt: new Date() })
            .where(eq(user.id, partnerGone.partnerId));

        const viewer = await seedActor("user");
        const response = await call("GET", "/leaderboards/partners", { token: viewer.token });
        expect(response.status).toBe(200);
        const json = await response.json<{ items: PartnerItem[] }>();
        const byId = new Map(json.items.map((item) => [item.partnerId, item]));
        expect(byId.get(partnerB.partnerId)).toEqual({
            rank: 1,
            partnerId: partnerB.partnerId,
            name: partnerB.partnerId,
            imageUrl: "https://storage.example.com/b.jpg",
            soldItems: 10,
            donatedItems: 0,
            totalItems: 10,
        });
        expect(byId.get(partnerA.partnerId)).toEqual({
            rank: 2,
            partnerId: partnerA.partnerId,
            name: partnerA.partnerId,
            imageUrl: null,
            soldItems: 4,
            donatedItems: 5,
            totalItems: 9,
        });
        expect(byId.get(partnerDonateOnly.partnerId)).toEqual({
            rank: 3,
            partnerId: partnerDonateOnly.partnerId,
            name: partnerDonateOnly.partnerId,
            imageUrl: null,
            soldItems: 0,
            donatedItems: 6,
            totalItems: 6,
        });
        expect(byId.has(partnerGone.partnerId)).toBe(false);
    });

    it("breaks ties by partnerId ascending", async () => {
        const fixture = await seedBoardPartner();
        const tieA = await seedBoardUser("donorPartner");
        const tieB = await seedBoardUser("donorPartner");
        const consumerId = await seedBoardUser("verifiedRecipient");
        for (const partnerId of [tieA, tieB]) {
            await seedReceiptRow({
                listingId: fixture.listingId,
                locationId: fixture.locationId,
                partnerId,
                consumerId,
                orderCode: `DS-${crypto.randomUUID()}`,
                qty: 7,
                issuedAt: IN_MONTH,
            });
        }
        const viewer = await seedActor();
        const json = await (
            await call("GET", "/leaderboards/partners", { token: viewer.token })
        ).json<{ items: PartnerItem[] }>();
        const pair = json.items.filter((item) => [tieA, tieB].includes(item.partnerId));
        expect(pair.map((item) => item.partnerId)).toEqual([tieA, tieB].sort());
        expect(pair[1]!.rank).toBe(pair[0]!.rank + 1);
    });

    it("returns 401 without a session", async () => {
        expect((await call("GET", "/leaderboards/partners")).status).toBe(401);
    });

    it("caps the board at 50 rows", async () => {
        const fixture = await seedBoardPartner();
        const consumerId = await seedBoardUser("verifiedRecipient");
        for (let i = 0; i < 51; i++) {
            const partnerId = await seedBoardUser("donorPartner");
            await seedReceiptRow({
                listingId: fixture.listingId,
                locationId: fixture.locationId,
                partnerId,
                consumerId,
                orderCode: `DS-${crypto.randomUUID()}`,
                qty: 1,
                issuedAt: IN_MONTH,
            });
        }
        const viewer = await seedActor();
        const json = await (
            await call("GET", "/leaderboards/partners", { token: viewer.token })
        ).json<{ items: PartnerItem[] }>();
        expect(json.items.length).toBe(50);
        expect(json.items.every((item, index) => item.rank === index + 1)).toBe(true);
    });
});

describe("GET /leaderboards/volunteers", () => {
    it("ranks volunteers by items distributed for the current month", async () => {
        const fixture = await seedBoardPartner();
        const recipientId = await seedBoardUser("verifiedRecipient");
        const volunteerA = await seedBoardUser("volunteer");
        const volunteerB = await seedBoardUser("volunteer", "https://storage.example.com/v.jpg");
        const volunteerGone = await seedBoardUser("volunteer");
        const deliver = (volunteerId: string | null, qty: number, deliveredAt?: Date) =>
            seedDistributionRow({
                listingId: fixture.listingId,
                partnerId: fixture.partnerId,
                recipientId,
                volunteerId,
                qty,
                status: "delivered",
                deliveredAt,
            });
        await deliver(volunteerA, 2, IN_MONTH);
        await deliver(volunteerA, 3, IN_MONTH);
        await deliver(volunteerB, 5, IN_MONTH);
        await deliver(volunteerGone, 100, IN_MONTH);
        await deliver(null, 10, IN_MONTH);
        await seedDistributionRow({
            listingId: fixture.listingId,
            partnerId: fixture.partnerId,
            recipientId,
            volunteerId: volunteerA,
            qty: 10,
            status: "accepted",
        });
        await deliver(volunteerA, 50, PREV_MONTH);
        await deliver(volunteerB, 50, NEXT_MONTH);
        await testDb()
            .update(user)
            .set({ deletedAt: new Date() })
            .where(eq(user.id, volunteerGone));

        const viewer = await seedActor();
        const response = await call("GET", "/leaderboards/volunteers", { token: viewer.token });
        expect(response.status).toBe(200);
        const json = await response.json<{ items: VolunteerItem[] }>();
        const byId = new Map(json.items.map((item) => [item.volunteerId, item]));
        expect(byId.get(volunteerA)).toEqual({
            rank: expect.any(Number),
            volunteerId: volunteerA,
            name: volunteerA,
            imageUrl: null,
            deliveredItems: 5,
        });
        expect(byId.get(volunteerB)).toEqual({
            rank: expect.any(Number),
            volunteerId: volunteerB,
            name: volunteerB,
            imageUrl: "https://storage.example.com/v.jpg",
            deliveredItems: 5,
        });
        expect(byId.has(volunteerGone)).toBe(false);
        const pair = json.items.filter((item) =>
            [volunteerA, volunteerB].includes(item.volunteerId),
        );
        expect(pair.map((item) => item.volunteerId)).toEqual([volunteerA, volunteerB].sort());
        expect(pair[1]!.rank).toBe(pair[0]!.rank + 1);
    });

    it("returns 401 without a session", async () => {
        expect((await call("GET", "/leaderboards/volunteers")).status).toBe(401);
    });

    it("caps the board at 50 rows", async () => {
        const fixture = await seedBoardPartner();
        const recipientId = await seedBoardUser("verifiedRecipient");
        for (let i = 0; i < 51; i++) {
            const volunteerId = await seedBoardUser("volunteer");
            await seedDistributionRow({
                listingId: fixture.listingId,
                partnerId: fixture.partnerId,
                recipientId,
                volunteerId,
                qty: 1,
                status: "delivered",
                deliveredAt: IN_MONTH,
            });
        }
        const viewer = await seedActor();
        const json = await (
            await call("GET", "/leaderboards/volunteers", { token: viewer.token })
        ).json<{ items: VolunteerItem[] }>();
        expect(json.items.length).toBe(50);
        expect(json.items.every((item, index) => item.rank === index + 1)).toBe(true);
    });
});

describe("GET /leaderboards/consumers", () => {
    it("ranks consumers by items bought for the current month", async () => {
        const fixture = await seedBoardPartner();
        const consumerA = await seedBoardUser("verifiedRecipient");
        const consumerB = await seedBoardUser(
            "verifiedRecipient",
            "https://storage.example.com/c.jpg",
        );
        const consumerGone = await seedBoardUser("verifiedRecipient");
        const consumerOutside = await seedBoardUser("verifiedRecipient");
        const buy = (consumerId: string, orderCode: string, qty: number, issuedAt: Date) =>
            seedReceiptRow({
                listingId: fixture.listingId,
                locationId: fixture.locationId,
                partnerId: fixture.partnerId,
                consumerId,
                orderCode,
                qty,
                issuedAt,
            });
        await buy(consumerA, `DS-${crypto.randomUUID()}`, 3, IN_MONTH);
        await buy(consumerA, `DN-${crypto.randomUUID()}`, 5, IN_MONTH);
        await buy(consumerB, `DS-${crypto.randomUUID()}`, 3, IN_MONTH);
        await buy(consumerGone, `DS-${crypto.randomUUID()}`, 100, IN_MONTH);
        await buy(consumerB, `DS-${crypto.randomUUID()}`, 50, PREV_MONTH);
        await buy(consumerOutside, `DS-${crypto.randomUUID()}`, 50, NEXT_MONTH);
        await testDb().update(user).set({ deletedAt: new Date() }).where(eq(user.id, consumerGone));

        const viewer = await seedActor();
        const response = await call("GET", "/leaderboards/consumers", { token: viewer.token });
        expect(response.status).toBe(200);
        const json = await response.json<{ items: ConsumerItem[] }>();
        const byId = new Map(json.items.map((item) => [item.consumerId, item]));
        expect(byId.get(consumerA)).toEqual({
            rank: expect.any(Number),
            consumerId: consumerA,
            name: consumerA,
            imageUrl: null,
            boughtItems: 3,
        });
        expect(byId.get(consumerB)).toEqual({
            rank: expect.any(Number),
            consumerId: consumerB,
            name: consumerB,
            imageUrl: "https://storage.example.com/c.jpg",
            boughtItems: 3,
        });
        expect(byId.has(consumerGone)).toBe(false);
        expect(byId.has(consumerOutside)).toBe(false);
        const pair = json.items.filter((item) => [consumerA, consumerB].includes(item.consumerId));
        expect(pair.map((item) => item.consumerId)).toEqual([consumerA, consumerB].sort());
        expect(pair[1]!.rank).toBe(pair[0]!.rank + 1);
    });

    it("returns 401 without a session", async () => {
        expect((await call("GET", "/leaderboards/consumers")).status).toBe(401);
    });

    it("caps the board at 50 rows", async () => {
        const fixture = await seedBoardPartner();
        for (let i = 0; i < 51; i++) {
            const consumerId = await seedBoardUser("verifiedRecipient");
            await seedReceiptRow({
                listingId: fixture.listingId,
                locationId: fixture.locationId,
                partnerId: fixture.partnerId,
                consumerId,
                orderCode: `DS-${crypto.randomUUID()}`,
                qty: 1,
                issuedAt: IN_MONTH,
            });
        }
        const viewer = await seedActor();
        const json = await (
            await call("GET", "/leaderboards/consumers", { token: viewer.token })
        ).json<{ items: ConsumerItem[] }>();
        expect(json.items.length).toBe(50);
        expect(json.items.every((item, index) => item.rank === index + 1)).toBe(true);
    });
});

describe("leaderboard access", () => {
    it("grants every role and admin a 200 on all boards", async () => {
        for (const role of [
            "user",
            "donorPartner",
            "verifiedRecipient",
            "volunteer",
            "admin",
        ] as const) {
            const viewer = await seedActor(role);
            for (const path of [
                "/leaderboards/partners",
                "/leaderboards/volunteers",
                "/leaderboards/consumers",
            ]) {
                expect((await call("GET", path, { token: viewer.token })).status).toBe(200);
            }
        }
    });

    it("writes no audit row for a board read", async () => {
        const viewer = await seedActor();
        await call("GET", "/leaderboards/partners", { token: viewer.token });
        await call("GET", "/leaderboards/volunteers", { token: viewer.token });
        await call("GET", "/leaderboards/consumers", { token: viewer.token });
        expect(await auditBy(viewer.userId)).toEqual([]);
    });
});
