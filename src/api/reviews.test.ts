import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { distribution } from "@/db/schemas/distribution";
import { reservation } from "@/db/schemas/reservation";
import {
    HOUR,
    applyMigrations,
    auditFor,
    call,
    readListingRow,
    seedActor,
    seedListing,
    seedNotificationDevice,
    seedPartner,
    stubFcm,
    testDb,
} from "./testing";

beforeAll(applyMigrations);

afterEach(() => {
    vi.unstubAllGlobals();
});

type ReviewJson = {
    id: string;
    reservationId: string | null;
    distributionId: string | null;
    listingId: string;
    partnerId: string;
    authorId: string;
    rating: number;
    comment: string | null;
    source: string;
    createdAt: string;
};

type Page = { items: ReviewJson[]; total: number; page: number; limit: number };

const donationListing = { channel: "donation", promoFormat: null, discountedPrice: null };

async function openClaim() {
    const partner = await seedPartner();
    const recipient = await seedActor("verifiedRecipient");
    const listingId = await seedListing(partner.userId, donationListing);
    const response = await call("POST", "/reservations", {
        token: recipient.token,
        body: { listingId, qty: 1 },
    });
    expect(response.status).toBe(201);
    const claim = await response.json<{ id: string; pin: string }>();
    return { partner, recipient, listingId, claim };
}

async function claimDonation() {
    const parties = await openClaim();
    const validated = await call("POST", `/reservations/${parties.claim.id}/validate`, {
        token: parties.partner.token,
        body: { pin: parties.claim.pin },
    });
    expect(validated.status).toBe(200);
    return parties;
}

async function openDistribution() {
    const partner = await seedPartner();
    const recipient = await seedActor("verifiedRecipient");
    const volunteer = await seedActor("volunteer");
    const listingId = await seedListing(partner.userId, donationListing);
    const response = await call("POST", "/distributions", {
        token: partner.token,
        body: { listingId, recipientId: recipient.userId, qty: 1 },
    });
    expect(response.status).toBe(201);
    const opened = await response.json<{ id: string }>();
    return { partner, recipient, volunteer, listingId, opened };
}

async function deliveredDistribution() {
    const parties = await openDistribution();
    const { partner, recipient, volunteer, listingId, opened } = parties;
    expect(
        (
            await call("POST", `/distributions/${opened.id}/accept`, {
                token: volunteer.token,
            })
        ).status,
    ).toBe(200);
    expect(
        (
            await call("POST", `/distributions/${opened.id}/pickup`, {
                token: volunteer.token,
            })
        ).status,
    ).toBe(200);
    expect(
        (
            await call("POST", `/distributions/${opened.id}/deliver`, {
                token: volunteer.token,
            })
        ).status,
    ).toBe(200);
    return { partner, recipient, volunteer, listingId, distributionId: opened.id };
}

async function seedReservationRow(input: {
    listingId: string;
    partnerId: string;
    consumerId: string;
    locationId: string;
    status: string;
}) {
    const id = crypto.randomUUID();
    const now = new Date();
    await testDb()
        .insert(reservation)
        .values({
            id,
            orderCode: `DS-${crypto.randomUUID().slice(0, 4).toUpperCase()}`,
            listingId: input.listingId,
            partnerId: input.partnerId,
            consumerId: input.consumerId,
            qty: 1,
            totalPrice: 0,
            pickupBy: new Date(now.getTime() + HOUR),
            locationId: input.locationId,
            status: input.status,
            createdAt: now,
            updatedAt: now,
        });
    return id;
}

async function seedDistributionRow(input: {
    listingId: string;
    partnerId: string;
    recipientId: string;
}) {
    const id = crypto.randomUUID();
    const now = new Date();
    await testDb().insert(distribution).values({
        id,
        listingId: input.listingId,
        partnerId: input.partnerId,
        recipientId: input.recipientId,
        qty: 1,
        status: "delivered",
        deliveredAt: now,
        createdAt: now,
    });
    return id;
}

describe("POST /reservations/:id/review", () => {
    it("reviews a completed reservation and counts on the listing", async () => {
        const { partner, recipient, listingId, claim } = await claimDonation();
        const response = await call("POST", `/reservations/${claim.id}/review`, {
            token: recipient.token,
            body: { rating: 5, comment: "Mantap" },
        });
        expect(response.status).toBe(201);
        const json = await response.json<ReviewJson>();
        expect(json).toMatchObject({
            reservationId: claim.id,
            distributionId: null,
            listingId,
            partnerId: partner.userId,
            authorId: recipient.userId,
            rating: 5,
            comment: "Mantap",
            source: "reservation",
        });
        expect(new Date(json.createdAt).toISOString()).toBe(json.createdAt);
        expect(await readListingRow(listingId)).toMatchObject({
            ratingSum: 5,
            reviewCount: 1,
        });
        expect(
            (await auditFor(json.id)).map((row) => [
                row.action,
                row.resource,
                row.actorId,
                row.metadata,
            ]),
        ).toEqual([
            [
                "review.create",
                "review",
                recipient.userId,
                JSON.stringify({ rating: 5, source: "reservation" }),
            ],
        ]);

        const detail = await call("GET", `/listings/${listingId}`, { token: recipient.token });
        expect(await detail.json<{ ratingAvg: number; reviewCount: number }>()).toMatchObject({
            ratingAvg: 5,
            reviewCount: 1,
        });

        const duplicate = await call("POST", `/reservations/${claim.id}/review`, {
            token: recipient.token,
            body: { rating: 4 },
        });
        expect(duplicate.status).toBe(409);
        expect(await readListingRow(listingId)).toMatchObject({
            ratingSum: 5,
            reviewCount: 1,
        });
    });

    it("allows a partner cancellation and rejects a consumer cancellation", async () => {
        const partnerCancelled = await openClaim();
        expect(
            (
                await call("POST", `/reservations/${partnerCancelled.claim.id}/cancel`, {
                    token: partnerCancelled.partner.token,
                })
            ).status,
        ).toBe(200);
        const allowed = await call("POST", `/reservations/${partnerCancelled.claim.id}/review`, {
            token: partnerCancelled.recipient.token,
            body: { rating: 4 },
        });
        expect(allowed.status).toBe(201);

        const consumerCancelled = await openClaim();
        expect(
            (
                await call("POST", `/reservations/${consumerCancelled.claim.id}/cancel`, {
                    token: consumerCancelled.recipient.token,
                })
            ).status,
        ).toBe(200);
        const denied = await call("POST", `/reservations/${consumerCancelled.claim.id}/review`, {
            token: consumerCancelled.recipient.token,
            body: { rating: 4 },
        });
        expect(denied.status).toBe(409);
    });

    it("rejects a pending reservation, a non-consumer, a self review and a missing one", async () => {
        const partner = await seedPartner();
        const buyer = await seedActor();
        const listingId = await seedListing(partner.userId);
        const pending = await (
            await call("POST", "/reservations", {
                token: buyer.token,
                body: { listingId, qty: 1 },
            })
        ).json<{ id: string }>();
        expect(
            (
                await call("POST", `/reservations/${pending.id}/review`, {
                    token: buyer.token,
                    body: { rating: 5 },
                })
            ).status,
        ).toBe(409);

        const other = await seedActor();
        const reservationId = await seedReservationRow({
            listingId,
            partnerId: partner.userId,
            consumerId: buyer.userId,
            locationId: partner.locationId,
            status: "completed",
        });
        expect(
            (
                await call("POST", `/reservations/${reservationId}/review`, {
                    token: other.token,
                    body: { rating: 5 },
                })
            ).status,
        ).toBe(403);

        const ownReservationId = await seedReservationRow({
            listingId,
            partnerId: partner.userId,
            consumerId: partner.userId,
            locationId: partner.locationId,
            status: "completed",
        });
        expect(
            (
                await call("POST", `/reservations/${ownReservationId}/review`, {
                    token: partner.token,
                    body: { rating: 5 },
                })
            ).status,
        ).toBe(409);

        expect(
            (
                await call("POST", "/reservations/missing/review", {
                    token: buyer.token,
                    body: { rating: 5 },
                })
            ).status,
        ).toBe(404);
    });

    it("returns 400 on an invalid body and 401 without a session", async () => {
        const { recipient, claim } = await claimDonation();
        for (const body of [
            { rating: 0 },
            { rating: 6 },
            { rating: 4.5 },
            { rating: 5, comment: "" },
            { rating: 5, comment: "x".repeat(1001) },
            { rating: 5, extra: true },
        ]) {
            expect(
                (
                    await call("POST", `/reservations/${claim.id}/review`, {
                        token: recipient.token,
                        body,
                    })
                ).status,
            ).toBe(400);
        }
        expect(
            (
                await call("POST", `/reservations/${claim.id}/review`, {
                    body: { rating: 5 },
                })
            ).status,
        ).toBe(401);
    });

    it("pushes review.created to the listing's partner", async () => {
        const { partner, recipient, claim, listingId } = await claimDonation();
        await seedNotificationDevice(partner.userId, "partner-device");
        const sends = stubFcm();
        expect(
            (
                await call("POST", `/reservations/${claim.id}/review`, {
                    token: recipient.token,
                    body: { rating: 5 },
                })
            ).status,
        ).toBe(201);
        await vi.waitFor(() => expect(sends).toHaveLength(1));
        expect(sends[0]?.data).toEqual({
            type: "review.created",
            reviewId: expect.any(String),
            listingId,
            reservationId: claim.id,
        });
    });
});

describe("POST /distributions/:id/review", () => {
    it("reviews a delivered distribution and rejects the rest", async () => {
        const { partner, recipient, listingId, distributionId } = await deliveredDistribution();
        const response = await call("POST", `/distributions/${distributionId}/review`, {
            token: recipient.token,
            body: { rating: 3 },
        });
        expect(response.status).toBe(201);
        const json = await response.json<ReviewJson>();
        expect(json).toMatchObject({
            reservationId: null,
            distributionId,
            listingId,
            partnerId: partner.userId,
            authorId: recipient.userId,
            rating: 3,
            comment: null,
            source: "distribution",
        });
        expect(await readListingRow(listingId)).toMatchObject({
            ratingSum: 3,
            reviewCount: 1,
        });

        expect(
            (
                await call("POST", `/distributions/${distributionId}/review`, {
                    token: recipient.token,
                    body: { rating: 4 },
                })
            ).status,
        ).toBe(409);
    });

    it("allows a cancelled distribution and rejects an open one", async () => {
        const cancelled = await openDistribution();
        expect(
            (
                await call("POST", `/distributions/${cancelled.opened.id}/cancel`, {
                    token: cancelled.partner.token,
                })
            ).status,
        ).toBe(200);
        expect(
            (
                await call("POST", `/distributions/${cancelled.opened.id}/review`, {
                    token: cancelled.recipient.token,
                    body: { rating: 4 },
                })
            ).status,
        ).toBe(201);

        const open = await openDistribution();
        expect(
            (
                await call("POST", `/distributions/${open.opened.id}/review`, {
                    token: open.recipient.token,
                    body: { rating: 4 },
                })
            ).status,
        ).toBe(409);
    });

    it("rejects a non-recipient, a self review and a missing distribution", async () => {
        const { partner, volunteer, listingId, distributionId } = await deliveredDistribution();
        expect(
            (
                await call("POST", `/distributions/${distributionId}/review`, {
                    token: volunteer.token,
                    body: { rating: 5 },
                })
            ).status,
        ).toBe(403);

        const ownId = await seedDistributionRow({
            listingId,
            partnerId: partner.userId,
            recipientId: partner.userId,
        });
        expect(
            (
                await call("POST", `/distributions/${ownId}/review`, {
                    token: partner.token,
                    body: { rating: 5 },
                })
            ).status,
        ).toBe(409);

        expect(
            (
                await call("POST", "/distributions/missing/review", {
                    token: partner.token,
                    body: { rating: 5 },
                })
            ).status,
        ).toBe(404);
    });
});

describe("GET review lists", () => {
    it("lists a listing's reviews with the author and keeps them after the listing closes", async () => {
        const { partner, recipient, listingId, claim } = await claimDonation();
        await call("POST", `/reservations/${claim.id}/review`, {
            token: recipient.token,
            body: { rating: 5, comment: "Enak" },
        });
        await call("POST", `/listings/${listingId}/close`, { token: partner.token });

        const response = await call("GET", `/listings/${listingId}/reviews`, {
            token: recipient.token,
        });
        expect(response.status).toBe(200);
        const json = await response.json<Page>();
        expect(json).toMatchObject({ total: 1, page: 1, limit: 20 });
        expect(json.items[0]).toMatchObject({
            rating: 5,
            comment: "Enak",
            authorName: expect.any(String),
            authorImage: null,
            source: "reservation",
        });

        expect(
            (await call("GET", "/listings/missing/reviews", { token: recipient.token })).status,
        ).toBe(404);
        expect(
            (await call("GET", `/listings/${listingId}/reviews?page=0`, { token: recipient.token }))
                .status,
        ).toBe(400);
        expect((await call("GET", `/listings/${listingId}/reviews`)).status).toBe(401);
    });

    it("returns only the caller's reviews", async () => {
        const { recipient, claim } = await claimDonation();
        await call("POST", `/reservations/${claim.id}/review`, {
            token: recipient.token,
            body: { rating: 5 },
        });
        const response = await call("GET", "/reviews", { token: recipient.token });
        expect(response.status).toBe(200);
        const json = await response.json<Page>();
        expect(json.total).toBe(1);
        expect(json.items[0]).toMatchObject({
            listingTitle: expect.any(String),
            orderCode: expect.stringMatching(/^DN-\d{4}$/),
        });

        const other = await seedActor();
        expect(
            (await (await call("GET", "/reviews", { token: other.token })).json<Page>()).total,
        ).toBe(0);
        expect((await call("GET", "/reviews")).status).toBe(401);
    });

    it("returns every review on the partner's listings", async () => {
        const { partner, recipient, claim, listingId } = await claimDonation();
        await call("POST", `/reservations/${claim.id}/review`, {
            token: recipient.token,
            body: { rating: 5 },
        });
        const delivered = await deliveredDistribution();
        await call("POST", `/distributions/${delivered.distributionId}/review`, {
            token: delivered.recipient.token,
            body: { rating: 4 },
        });

        const mine = await call("GET", "/reviews/partner", { token: partner.token });
        expect(mine.status).toBe(200);
        expect((await mine.json<Page>()).total).toBe(1);

        const own = await call("GET", "/reviews/partner", {
            token: delivered.partner.token,
        });
        const page = await own.json<Page>();
        expect(page.total).toBe(1);
        expect(page.items[0]).toMatchObject({
            distributionId: delivered.distributionId,
            orderCode: null,
            authorName: expect.any(String),
        });

        expect((await call("GET", "/reviews/partner", { token: recipient.token })).status).toBe(
            403,
        );
        expect(listingId).toBeTruthy();
    });

    it("returns a partner's aggregate rating and 404 for non-partners", async () => {
        const partner = await seedPartner();
        const listingId = await seedListing(partner.userId, donationListing);
        const first = await seedActor("verifiedRecipient");
        const second = await seedActor("verifiedRecipient");
        for (const [actor, rating] of [
            [first, 5],
            [second, 2],
        ] as const) {
            const claim = await (
                await call("POST", "/reservations", {
                    token: actor.token,
                    body: { listingId, qty: 1 },
                })
            ).json<{ id: string; pin: string }>();
            expect(
                (
                    await call("POST", `/reservations/${claim.id}/validate`, {
                        token: partner.token,
                        body: { pin: claim.pin },
                    })
                ).status,
            ).toBe(200);
            expect(
                (
                    await call("POST", `/reservations/${claim.id}/review`, {
                        token: actor.token,
                        body: { rating },
                    })
                ).status,
            ).toBe(201);
        }

        const viewer = await seedActor();
        const response = await call("GET", `/partners/${partner.userId}/rating`, {
            token: viewer.token,
        });
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ ratingAvg: 3.5, reviewCount: 2 });

        const noReviews = await seedPartner();
        expect(
            await (
                await call("GET", `/partners/${noReviews.userId}/rating`, { token: viewer.token })
            ).json(),
        ).toEqual({ ratingAvg: null, reviewCount: 0 });

        expect(
            (await call("GET", `/partners/${viewer.userId}/rating`, { token: viewer.token }))
                .status,
        ).toBe(404);
        expect(
            (await call("GET", "/partners/missing/rating", { token: viewer.token })).status,
        ).toBe(404);
    });
});
