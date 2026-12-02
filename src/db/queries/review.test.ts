import { eq } from "drizzle-orm";
import { applyD1Migrations, env } from "cloudflare:test";
import type { D1Migration } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { createDb } from "@/db/db";
import type { Database } from "@/db/db";
import {
    createDistributionReview,
    createReservationReview,
    listPartnerReviews,
    readListingReviews,
    readMyReviews,
    readPartnerRating,
} from "./review";
import { auditlog } from "@/db/schemas/auditlog";
import { distribution } from "@/db/schemas/distribution";
import { listing, listingInsertSchema } from "@/db/schemas/listing";
import { location } from "@/db/schemas/location";
import { reservation } from "@/db/schemas/reservation";
import { review } from "@/db/schemas/review";
import { user } from "@/db/schemas/user";

beforeAll(async () => {
    const migrations = (env as typeof env & { MIGRATIONS: D1Migration[] }).MIGRATIONS;
    await applyD1Migrations(env.DB, migrations);
});

const NOW = new Date("2026-06-01T10:00:00Z");
const LATER = new Date("2026-06-05T10:00:00Z");

function audit(actorId: string) {
    return { actorId, action: "review.create", resource: "review" };
}

async function seedUser(db: Database, role: string | null, name: string) {
    const userId = crypto.randomUUID();
    await db.insert(user).values({
        id: userId,
        name,
        email: `${userId}@example.com`,
        emailVerified: true,
        role,
        createdAt: NOW,
        updatedAt: NOW,
    });
    return userId;
}

async function seedPartnerWithListing(db: Database) {
    const partnerId = await seedUser(db, "donorPartner", "Partner");
    const locationId = crypto.randomUUID();
    await db.insert(location).values({
        id: locationId,
        userId: partnerId,
        address: "Jl. Test No. 1",
        lat: -6.2,
        lng: 106.8,
        createdAt: NOW,
    });
    const values = listingInsertSchema.parse({
        id: crypto.randomUUID(),
        partnerId,
        name: "Nasi box",
        title: "Nasi box malam",
        description: "Fresh nasi box",
        channel: "donation",
        remainingQty: 5,
        safeUntil: LATER,
        halal: "certified",
        category: "prepared",
        allergens: [],
        hygienist: true,
        imageKey: "listings/img.jpg",
        createdAt: NOW,
        updatedAt: NOW,
    });
    await db.insert(listing).values(values);
    return { partnerId, listingId: values.id, locationId };
}

async function seedReservation(
    db: Database,
    input: { listingId: string; partnerId: string; consumerId: string; locationId: string },
) {
    const id = crypto.randomUUID();
    await db.insert(reservation).values({
        id,
        orderCode: `DS-${crypto.randomUUID().slice(0, 4).toUpperCase()}`,
        listingId: input.listingId,
        partnerId: input.partnerId,
        consumerId: input.consumerId,
        qty: 1,
        totalPrice: 0,
        pickupBy: LATER,
        locationId: input.locationId,
        status: "completed",
        createdAt: NOW,
        updatedAt: NOW,
    });
    return id;
}

async function seedDistribution(
    db: Database,
    input: { listingId: string; partnerId: string; recipientId: string },
) {
    const id = crypto.randomUUID();
    await db.insert(distribution).values({
        id,
        listingId: input.listingId,
        partnerId: input.partnerId,
        recipientId: input.recipientId,
        qty: 1,
        status: "delivered",
        deliveredAt: NOW,
        createdAt: NOW,
    });
    return id;
}

async function readListingRating(db: Database, listingId: string) {
    const [row] = await db
        .select({ ratingSum: listing.ratingSum, reviewCount: listing.reviewCount })
        .from(listing)
        .where(eq(listing.id, listingId));
    return row;
}

describe("createReservationReview", () => {
    it("inserts the review, points the reservation, counts on the listing and audits", async () => {
        const db = createDb(env.DB);
        const { partnerId, listingId, locationId } = await seedPartnerWithListing(db);
        const consumerId = await seedUser(db, null, "Consumer");
        const reservationId = await seedReservation(db, {
            listingId,
            partnerId,
            consumerId,
            locationId,
        });
        const reviewId = crypto.randomUUID();

        const created = await createReservationReview(
            db,
            {
                id: reviewId,
                reservationId,
                listingId,
                partnerId,
                authorId: consumerId,
                rating: 4,
                comment: "Enak",
                now: NOW,
            },
            audit(consumerId),
        );

        expect(created).toMatchObject({
            id: reviewId,
            reservationId,
            distributionId: null,
            listingId,
            partnerId,
            authorId: consumerId,
            rating: 4,
            comment: "Enak",
        });
        expect(await readListingRating(db, listingId)).toEqual({
            ratingSum: 4,
            reviewCount: 1,
        });
        const [reservationRow] = await db
            .select({ reviewId: reservation.reviewId })
            .from(reservation)
            .where(eq(reservation.id, reservationId));
        expect(reservationRow?.reviewId).toBe(reviewId);
        const [auditRow] = await db
            .select()
            .from(auditlog)
            .where(eq(auditlog.resourceId, reviewId));
        expect(auditRow).toMatchObject({
            action: "review.create",
            resource: "review",
            actorId: consumerId,
            metadata: null,
        });
    });

    it("rejects a second review for the same reservation without changing the counters", async () => {
        const db = createDb(env.DB);
        const { partnerId, listingId, locationId } = await seedPartnerWithListing(db);
        const consumerId = await seedUser(db, null, "Consumer");
        const reservationId = await seedReservation(db, {
            listingId,
            partnerId,
            consumerId,
            locationId,
        });
        const input = {
            reservationId,
            listingId,
            partnerId,
            authorId: consumerId,
            rating: 5,
            comment: null,
            now: NOW,
        };

        expect(
            await createReservationReview(
                db,
                { ...input, id: crypto.randomUUID() },
                audit(consumerId),
            ),
        ).not.toBeNull();
        expect(
            await createReservationReview(
                db,
                { ...input, id: crypto.randomUUID() },
                audit(consumerId),
            ),
        ).toBeNull();
        expect(await readListingRating(db, listingId)).toEqual({
            ratingSum: 5,
            reviewCount: 1,
        });
    });

    it("enforces exactly one target at the table", async () => {
        const db = createDb(env.DB);
        const { partnerId, listingId } = await seedPartnerWithListing(db);
        const authorId = await seedUser(db, null, "Consumer");
        const base = {
            id: crypto.randomUUID(),
            listingId,
            partnerId,
            authorId,
            rating: 5,
            createdAt: NOW,
        };
        await expect(db.insert(review).values(base)).rejects.toThrow();
        await expect(
            db.insert(review).values({
                ...base,
                id: crypto.randomUUID(),
                reservationId: crypto.randomUUID(),
                distributionId: crypto.randomUUID(),
            }),
        ).rejects.toThrow();
    });
});

describe("createDistributionReview", () => {
    it("inserts the review, points the distribution and counts on the listing", async () => {
        const db = createDb(env.DB);
        const { partnerId, listingId } = await seedPartnerWithListing(db);
        const recipientId = await seedUser(db, "verifiedRecipient", "Recipient");
        const distributionId = await seedDistribution(db, {
            listingId,
            partnerId,
            recipientId,
        });
        const reviewId = crypto.randomUUID();

        const created = await createDistributionReview(
            db,
            {
                id: reviewId,
                distributionId,
                listingId,
                partnerId,
                authorId: recipientId,
                rating: 3,
                comment: null,
                now: NOW,
            },
            audit(recipientId),
        );

        expect(created).toMatchObject({
            id: reviewId,
            reservationId: null,
            distributionId,
            rating: 3,
            comment: null,
        });
        expect(await readListingRating(db, listingId)).toEqual({
            ratingSum: 3,
            reviewCount: 1,
        });
        const [distributionRow] = await db
            .select({ reviewId: distribution.reviewId })
            .from(distribution)
            .where(eq(distribution.id, distributionId));
        expect(distributionRow?.reviewId).toBe(reviewId);
        expect(
            await createDistributionReview(
                db,
                {
                    id: crypto.randomUUID(),
                    distributionId,
                    listingId,
                    partnerId,
                    authorId: recipientId,
                    rating: 3,
                    comment: null,
                    now: NOW,
                },
                audit(recipientId),
            ),
        ).toBeNull();
    });
});

describe("review reads", () => {
    it("lists a listing's reviews with the author, newest first", async () => {
        const db = createDb(env.DB);
        const { partnerId, listingId, locationId } = await seedPartnerWithListing(db);
        const consumerId = await seedUser(db, null, "Budi");
        const reservationId = await seedReservation(db, {
            listingId,
            partnerId,
            consumerId,
            locationId,
        });
        await createReservationReview(
            db,
            {
                id: crypto.randomUUID(),
                reservationId,
                listingId,
                partnerId,
                authorId: consumerId,
                rating: 4,
                comment: null,
                now: NOW,
            },
            audit(consumerId),
        );

        const page = await readListingReviews(db, listingId);
        expect(page.total).toBe(1);
        expect(page.items[0]).toMatchObject({
            reservationId,
            authorName: "Budi",
            authorImage: null,
            rating: 4,
        });
        expect((await readListingReviews(db, "missing")).total).toBe(0);
    });

    it("lists the caller's reviews with the listing title and order code", async () => {
        const db = createDb(env.DB);
        const { partnerId, listingId, locationId } = await seedPartnerWithListing(db);
        const consumerId = await seedUser(db, null, "Budi");
        const reservationId = await seedReservation(db, {
            listingId,
            partnerId,
            consumerId,
            locationId,
        });
        await createReservationReview(
            db,
            {
                id: crypto.randomUUID(),
                reservationId,
                listingId,
                partnerId,
                authorId: consumerId,
                rating: 5,
                comment: "Mantap",
                now: NOW,
            },
            audit(consumerId),
        );

        const mine = await readMyReviews(db, consumerId);
        expect(mine.total).toBe(1);
        expect(mine.items[0]).toMatchObject({
            listingTitle: "Nasi box malam",
            orderCode: (
                await db
                    .select({ orderCode: reservation.orderCode })
                    .from(reservation)
                    .where(eq(reservation.id, reservationId))
            )[0]?.orderCode,
        });
        expect((await readMyReviews(db, partnerId)).total).toBe(0);
    });

    it("lists partner reviews with the author and gift order code null for distributions", async () => {
        const db = createDb(env.DB);
        const { partnerId, listingId, locationId } = await seedPartnerWithListing(db);
        const consumerId = await seedUser(db, null, "Budi");
        const recipientId = await seedUser(db, "verifiedRecipient", "Siti");
        const reservationId = await seedReservation(db, {
            listingId,
            partnerId,
            consumerId,
            locationId,
        });
        const distributionId = await seedDistribution(db, {
            listingId,
            partnerId,
            recipientId,
        });
        await createReservationReview(
            db,
            {
                id: crypto.randomUUID(),
                reservationId,
                listingId,
                partnerId,
                authorId: consumerId,
                rating: 4,
                comment: null,
                now: new Date(NOW.getTime() + 1000),
            },
            audit(consumerId),
        );
        await createDistributionReview(
            db,
            {
                id: crypto.randomUUID(),
                distributionId,
                listingId,
                partnerId,
                authorId: recipientId,
                rating: 5,
                comment: null,
                now: NOW,
            },
            audit(recipientId),
        );

        const page = await listPartnerReviews(db, partnerId);
        expect(page.total).toBe(2);
        expect(page.items.map((item) => [item.authorName, item.orderCode === null])).toEqual([
            ["Budi", false],
            ["Siti", true],
        ]);
    });

    it("sums the live reviews for the partner rating", async () => {
        const db = createDb(env.DB);
        const { partnerId, listingId, locationId } = await seedPartnerWithListing(db);
        const first = await seedUser(db, null, "Budi");
        const second = await seedUser(db, null, "Siti");
        const firstReservation = await seedReservation(db, {
            listingId,
            partnerId,
            consumerId: first,
            locationId,
        });
        const secondReservation = await seedReservation(db, {
            listingId,
            partnerId,
            consumerId: second,
            locationId,
        });
        const firstReviewId = crypto.randomUUID();
        await createReservationReview(
            db,
            {
                id: firstReviewId,
                reservationId: firstReservation,
                listingId,
                partnerId,
                authorId: first,
                rating: 5,
                comment: null,
                now: NOW,
            },
            audit(first),
        );
        await createReservationReview(
            db,
            {
                id: crypto.randomUUID(),
                reservationId: secondReservation,
                listingId,
                partnerId,
                authorId: second,
                rating: 2,
                comment: null,
                now: NOW,
            },
            audit(second),
        );

        expect(await readPartnerRating(db, partnerId)).toEqual({
            ratingSum: 7,
            reviewCount: 2,
        });

        await db.update(review).set({ deletedAt: NOW }).where(eq(review.id, firstReviewId));
        expect(await readPartnerRating(db, partnerId)).toEqual({
            ratingSum: 2,
            reviewCount: 1,
        });
        expect(await readPartnerRating(db, "missing")).toEqual({
            ratingSum: 0,
            reviewCount: 0,
        });
    });
});
