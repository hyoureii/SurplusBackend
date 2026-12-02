import { and, count, desc, eq, isNull, sql } from "drizzle-orm";
import { isConstraintError, runBatch } from "@/db/db";
import type { Database } from "@/db/db";
import { auditStatement } from "@/db/queries/auditlog";
import type { AuditEntry } from "@/db/queries/auditlog";
import type { Paged } from "./pagination";
import { pageParams, paginate } from "./pagination";
import { distribution } from "@/db/schemas/distribution";
import { listing } from "@/db/schemas/listing";
import { reservation } from "@/db/schemas/reservation";
import { review } from "@/db/schemas/review";
import { user } from "@/db/schemas/user";

export type Review = typeof review.$inferSelect;

export type ListingReviewItem = Review & {
    authorName: string;
    authorImage: string | null;
};

export type MyReviewItem = Review & {
    listingTitle: string;
    orderCode: string | null;
};

export type PartnerReviewItem = MyReviewItem & {
    authorName: string;
    authorImage: string | null;
};

const reviewColumns = {
    id: review.id,
    reservationId: review.reservationId,
    distributionId: review.distributionId,
    listingId: review.listingId,
    partnerId: review.partnerId,
    authorId: review.authorId,
    rating: review.rating,
    comment: review.comment,
    createdAt: review.createdAt,
    deletedAt: review.deletedAt,
};

export type CreateReservationReviewInput = {
    id: string;
    reservationId: string;
    listingId: string;
    partnerId: string;
    authorId: string;
    rating: number;
    comment: string | null;
    now: Date;
};

export type CreateDistributionReviewInput = {
    id: string;
    distributionId: string;
    listingId: string;
    partnerId: string;
    authorId: string;
    rating: number;
    comment: string | null;
    now: Date;
};

function incrementListingRatingStatement(db: Database, listingId: string, rating: number) {
    return db
        .update(listing)
        .set({
            ratingSum: sql`${listing.ratingSum} + ${rating}`,
            reviewCount: sql`${listing.reviewCount} + 1`,
        })
        .where(eq(listing.id, listingId));
}

export async function createReservationReview(
    db: Database,
    input: CreateReservationReviewInput,
    audit: AuditEntry,
): Promise<Review | null> {
    try {
        const results = await runBatch(db, [
            db
                .insert(review)
                .values({
                    id: input.id,
                    reservationId: input.reservationId,
                    listingId: input.listingId,
                    partnerId: input.partnerId,
                    authorId: input.authorId,
                    rating: input.rating,
                    comment: input.comment,
                    createdAt: input.now,
                })
                .returning(),
            db
                .update(reservation)
                .set({ reviewId: input.id })
                .where(and(eq(reservation.id, input.reservationId), isNull(reservation.reviewId))),
            incrementListingRatingStatement(db, input.listingId, input.rating),
            auditStatement(db, { ...audit, resourceId: input.id }, input.now),
        ]);
        return (results[0] as Review[])[0] ?? null;
    } catch (error) {
        if (isConstraintError(error)) {
            return null;
        }
        throw error;
    }
}

export async function createDistributionReview(
    db: Database,
    input: CreateDistributionReviewInput,
    audit: AuditEntry,
): Promise<Review | null> {
    try {
        const results = await runBatch(db, [
            db
                .insert(review)
                .values({
                    id: input.id,
                    distributionId: input.distributionId,
                    listingId: input.listingId,
                    partnerId: input.partnerId,
                    authorId: input.authorId,
                    rating: input.rating,
                    comment: input.comment,
                    createdAt: input.now,
                })
                .returning(),
            db
                .update(distribution)
                .set({ reviewId: input.id })
                .where(
                    and(eq(distribution.id, input.distributionId), isNull(distribution.reviewId)),
                ),
            incrementListingRatingStatement(db, input.listingId, input.rating),
            auditStatement(db, { ...audit, resourceId: input.id }, input.now),
        ]);
        return (results[0] as Review[])[0] ?? null;
    } catch (error) {
        if (isConstraintError(error)) {
            return null;
        }
        throw error;
    }
}

export async function readListingReviews(
    db: Database,
    listingId: string,
    page?: number,
    limit?: number,
): Promise<Paged<ListingReviewItem>> {
    const params = pageParams(page, limit);
    const where = and(eq(review.listingId, listingId), isNull(review.deletedAt));
    const itemsQuery = db
        .select({
            ...reviewColumns,
            authorName: user.name,
            authorImage: user.image,
        })
        .from(review)
        .innerJoin(user, eq(review.authorId, user.id))
        .where(where)
        .orderBy(desc(review.createdAt))
        .limit(params.limit)
        .offset(params.offset);
    const countQuery = db.select({ count: count() }).from(review).where(where);
    return paginate<ListingReviewItem>(db, params, itemsQuery, countQuery);
}

export async function readMyReviews(
    db: Database,
    authorId: string,
    page?: number,
    limit?: number,
): Promise<Paged<MyReviewItem>> {
    const params = pageParams(page, limit);
    const where = and(eq(review.authorId, authorId), isNull(review.deletedAt));
    const itemsQuery = db
        .select({
            ...reviewColumns,
            listingTitle: listing.title,
            orderCode: reservation.orderCode,
        })
        .from(review)
        .innerJoin(listing, eq(review.listingId, listing.id))
        .leftJoin(reservation, eq(review.reservationId, reservation.id))
        .where(where)
        .orderBy(desc(review.createdAt))
        .limit(params.limit)
        .offset(params.offset);
    const countQuery = db.select({ count: count() }).from(review).where(where);
    return paginate<MyReviewItem>(db, params, itemsQuery, countQuery);
}

export async function listPartnerReviews(
    db: Database,
    partnerId: string,
    page?: number,
    limit?: number,
): Promise<Paged<PartnerReviewItem>> {
    const params = pageParams(page, limit);
    const where = and(eq(review.partnerId, partnerId), isNull(review.deletedAt));
    const itemsQuery = db
        .select({
            ...reviewColumns,
            listingTitle: listing.title,
            orderCode: reservation.orderCode,
            authorName: user.name,
            authorImage: user.image,
        })
        .from(review)
        .innerJoin(listing, eq(review.listingId, listing.id))
        .leftJoin(reservation, eq(review.reservationId, reservation.id))
        .innerJoin(user, eq(review.authorId, user.id))
        .where(where)
        .orderBy(desc(review.createdAt))
        .limit(params.limit)
        .offset(params.offset);
    const countQuery = db.select({ count: count() }).from(review).where(where);
    return paginate<PartnerReviewItem>(db, params, itemsQuery, countQuery);
}

export type PartnerRatingSummary = {
    ratingSum: number;
    reviewCount: number;
};

export async function readPartnerRating(
    db: Database,
    partnerId: string,
): Promise<PartnerRatingSummary> {
    const [row] = await db
        .select({
            ratingSum: sql<number>`COALESCE(SUM(${review.rating}), 0)`,
            reviewCount: count(),
        })
        .from(review)
        .where(and(eq(review.partnerId, partnerId), isNull(review.deletedAt)));
    return {
        ratingSum: row?.ratingSum ?? 0,
        reviewCount: row?.reviewCount ?? 0,
    };
}
