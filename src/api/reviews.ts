import { Hono } from "hono";
import { describeRoute, validator } from "hono-openapi";
import { z } from "zod";
import { errorResponses, jsonResponse, paginated } from "@/api/openapi";
import { averageRating, pageQuerySchema, validationHook } from "@/api/shared";
import { createDb } from "@/db/db";
import type { AuditEntry } from "@/db/queries/auditlog";
import { readDistributionById } from "@/db/queries/distribution";
import { readListingById } from "@/db/queries/listing";
import { readReservationById } from "@/db/queries/reservation";
import {
    createDistributionReview,
    createReservationReview,
    listPartnerReviews,
    readListingReviews,
    readMyReviews,
    readPartnerRating,
} from "@/db/queries/review";
import type {
    ListingReviewItem,
    MyReviewItem,
    PartnerReviewItem,
    Review,
} from "@/db/queries/review";
import { readUserById } from "@/db/queries/user";
import { reviewInsertSchema } from "@/db/schemas/review";
import { parseEnv } from "@/lib/env";
import { notifyUser } from "@/lib/push";
import { requirePermission } from "@/middleware/permission";
import { requireSession, type AuthEnv } from "@/middleware/session";

export const reviewRoutes = new Hono<AuthEnv>();

const reviewBodySchema = z.strictObject({
    rating: z.number().int().min(1).max(5),
    comment: z.string().min(1).max(1000).optional(),
});

const reviewSource = z.enum(["reservation", "distribution"]);

const reviewRowSchema = reviewInsertSchema
    .extend({
        reservationId: z.string().nullable(),
        distributionId: z.string().nullable(),
        comment: z.string().nullable(),
        createdAt: z.iso.datetime(),
        deletedAt: z.iso.datetime().nullable(),
        source: reviewSource,
    })
    .meta({ ref: "Review" });

const listingReviewSchema = reviewRowSchema
    .extend({ authorName: z.string(), authorImage: z.string().nullable() })
    .meta({ ref: "ListingReview" });

const myReviewSchema = reviewRowSchema
    .extend({ listingTitle: z.string(), orderCode: z.string().nullable() })
    .meta({ ref: "MyReview" });

const partnerReviewSchema = myReviewSchema
    .extend({ authorName: z.string(), authorImage: z.string().nullable() })
    .meta({ ref: "PartnerReview" });

const partnerRatingSchema = z
    .object({ ratingAvg: z.number().nullable(), reviewCount: z.number().int() })
    .meta({ ref: "PartnerRating" });

type ReviewFields = {
    id: string;
    reservationId: string | null;
    distributionId: string | null;
    listingId: string;
    partnerId: string;
    authorId: string;
    rating: number;
    comment: string | null;
    createdAt: string;
    deletedAt: string | null;
    source: z.infer<typeof reviewSource>;
};

function reviewFields(row: Review): ReviewFields {
    return {
        id: row.id,
        reservationId: row.reservationId,
        distributionId: row.distributionId,
        listingId: row.listingId,
        partnerId: row.partnerId,
        authorId: row.authorId,
        rating: row.rating,
        comment: row.comment,
        createdAt: row.createdAt.toISOString(),
        deletedAt: row.deletedAt ? row.deletedAt.toISOString() : null,
        source: row.reservationId !== null ? "reservation" : "distribution",
    };
}

function listingReviewBody(row: ListingReviewItem) {
    return { ...reviewFields(row), authorName: row.authorName, authorImage: row.authorImage };
}

function myReviewBody(row: MyReviewItem) {
    return { ...reviewFields(row), listingTitle: row.listingTitle, orderCode: row.orderCode };
}

function partnerReviewBody(row: PartnerReviewItem) {
    return {
        ...reviewFields(row),
        listingTitle: row.listingTitle,
        orderCode: row.orderCode,
        authorName: row.authorName,
        authorImage: row.authorImage,
    };
}

function reviewAudit(
    actorId: string,
    rating: number,
    source: z.infer<typeof reviewSource>,
): AuditEntry {
    return { actorId, action: "review.create", resource: "review", metadata: { rating, source } };
}

reviewRoutes.post(
    "/reservations/:id/review",
    describeRoute({
        tags: ["reviews"],
        summary: "Review a reservation",
        description:
            "Needs `review:create`. Only the reservation's consumer, once it is `completed` or cancelled by the partner, and never on their own listing. A duplicate review is `409`.",
        responses: {
            201: jsonResponse("The created review", reviewRowSchema),
            ...errorResponses(400, 401, 403, 404, 409),
        },
    }),
    requireSession,
    requirePermission({ review: ["create"] }),
    validator("json", reviewBodySchema, validationHook),
    async (c) => {
        const body = c.req.valid("json");
        const id = c.req.param("id");
        const env = parseEnv(c.env);
        const db = createDb(c.env.DB);
        const reservation = await readReservationById(db, id);
        if (!reservation) {
            return c.json({ error: "Not found" }, 404);
        }
        if (reservation.consumerId !== c.var.user.id) {
            return c.json({ error: "Forbidden" }, 403);
        }
        const reviewable =
            reservation.status === "completed" ||
            (reservation.status === "cancelled" &&
                reservation.cancelledById === reservation.partnerId);
        if (!reviewable) {
            return c.json({ error: "Reservation is not reviewable" }, 409);
        }
        if (reservation.consumerId === reservation.partnerId) {
            return c.json({ error: "You cannot review your own listing" }, 409);
        }
        if (reservation.reviewId) {
            return c.json({ error: "Reservation already reviewed" }, 409);
        }
        const reviewId = crypto.randomUUID();
        const created = await createReservationReview(
            db,
            {
                id: reviewId,
                reservationId: reservation.id,
                listingId: reservation.listingId,
                partnerId: reservation.partnerId,
                authorId: c.var.user.id,
                rating: body.rating,
                comment: body.comment ?? null,
                now: new Date(),
            },
            reviewAudit(c.var.user.id, body.rating, "reservation"),
        );
        if (!created) {
            return c.json({ error: "Reservation already reviewed" }, 409);
        }
        await notifyUser(db, c.executionCtx, env, created.partnerId, {
            type: "review.created",
            reviewId: created.id,
            listingId: created.listingId,
            reservationId: created.reservationId ?? undefined,
        });
        return c.json(reviewFields(created), 201);
    },
);

reviewRoutes.post(
    "/distributions/:id/review",
    describeRoute({
        tags: ["reviews"],
        summary: "Review a distribution",
        description:
            "Needs `review:create`. Only the distribution's recipient, once it is `delivered` or `cancelled`, and never on their own listing. A duplicate review is `409`.",
        responses: {
            201: jsonResponse("The created review", reviewRowSchema),
            ...errorResponses(400, 401, 403, 404, 409),
        },
    }),
    requireSession,
    requirePermission({ review: ["create"] }),
    validator("json", reviewBodySchema, validationHook),
    async (c) => {
        const body = c.req.valid("json");
        const id = c.req.param("id");
        const env = parseEnv(c.env);
        const db = createDb(c.env.DB);
        const distribution = await readDistributionById(db, id);
        if (!distribution) {
            return c.json({ error: "Not found" }, 404);
        }
        if (distribution.recipientId !== c.var.user.id) {
            return c.json({ error: "Forbidden" }, 403);
        }
        if (distribution.status !== "delivered" && distribution.status !== "cancelled") {
            return c.json({ error: "Distribution is not reviewable" }, 409);
        }
        if (distribution.recipientId === distribution.partnerId) {
            return c.json({ error: "You cannot review your own listing" }, 409);
        }
        if (distribution.reviewId) {
            return c.json({ error: "Distribution already reviewed" }, 409);
        }
        const reviewId = crypto.randomUUID();
        const created = await createDistributionReview(
            db,
            {
                id: reviewId,
                distributionId: distribution.id,
                listingId: distribution.listingId,
                partnerId: distribution.partnerId,
                authorId: c.var.user.id,
                rating: body.rating,
                comment: body.comment ?? null,
                now: new Date(),
            },
            reviewAudit(c.var.user.id, body.rating, "distribution"),
        );
        if (!created) {
            return c.json({ error: "Distribution already reviewed" }, 409);
        }
        await notifyUser(db, c.executionCtx, env, created.partnerId, {
            type: "review.created",
            reviewId: created.id,
            listingId: created.listingId,
            distributionId: created.distributionId ?? undefined,
        });
        return c.json(reviewFields(created), 201);
    },
);

reviewRoutes.get(
    "/listings/:id/reviews",
    describeRoute({
        tags: ["reviews"],
        summary: "List the reviews published under a listing",
        description:
            "Needs `review:browse`. Returns reviews from both flows, newest first, and keeps working after the listing leaves `active`.",
        responses: {
            200: jsonResponse("A page of reviews", paginated(listingReviewSchema)),
            ...errorResponses(400, 401, 403, 404),
        },
    }),
    requireSession,
    requirePermission({ review: ["browse"] }),
    validator("query", pageQuerySchema, validationHook),
    async (c) => {
        const query = c.req.valid("query");
        const id = c.req.param("id");
        const db = createDb(c.env.DB);
        if (!(await readListingById(db, id))) {
            return c.json({ error: "Not found" }, 404);
        }
        const page = await readListingReviews(db, id, query.page, query.limit);
        return c.json({ ...page, items: page.items.map(listingReviewBody) });
    },
);

reviewRoutes.get(
    "/reviews",
    describeRoute({
        tags: ["reviews"],
        summary: "List the caller's own reviews",
        description: "Needs `review:read:me`. Returns only reviews the caller wrote, newest first.",
        responses: {
            200: jsonResponse("A page of the caller's reviews", paginated(myReviewSchema)),
            ...errorResponses(400, 401, 403),
        },
    }),
    requireSession,
    requirePermission({ review: ["read:me"] }),
    validator("query", pageQuerySchema, validationHook),
    async (c) => {
        const query = c.req.valid("query");
        const page = await readMyReviews(
            createDb(c.env.DB),
            c.var.user.id,
            query.page,
            query.limit,
        );
        return c.json({ ...page, items: page.items.map(myReviewBody) });
    },
);

reviewRoutes.get(
    "/reviews/partner",
    describeRoute({
        tags: ["reviews"],
        summary: "List the reviews on the partner's listings",
        description:
            "Needs `review:read:partner`. Returns only reviews on listings the caller owns, newest first.",
        responses: {
            200: jsonResponse("A page of the partner's reviews", paginated(partnerReviewSchema)),
            ...errorResponses(400, 401, 403),
        },
    }),
    requireSession,
    requirePermission({ review: ["read:partner"] }),
    validator("query", pageQuerySchema, validationHook),
    async (c) => {
        const query = c.req.valid("query");
        const page = await listPartnerReviews(
            createDb(c.env.DB),
            c.var.user.id,
            query.page,
            query.limit,
        );
        return c.json({ ...page, items: page.items.map(partnerReviewBody) });
    },
);

reviewRoutes.get(
    "/partners/:id/rating",
    describeRoute({
        tags: ["reviews"],
        summary: "Read a partner's aggregate rating",
        description:
            "Needs `review:browse`. A missing or soft deleted user, or a user who is not a donorPartner, is `404`. A partner with no reviews returns `ratingAvg: null` and `reviewCount: 0`.",
        responses: {
            200: jsonResponse("The partner's aggregate rating", partnerRatingSchema),
            ...errorResponses(401, 403, 404),
        },
    }),
    requireSession,
    requirePermission({ review: ["browse"] }),
    async (c) => {
        const id = c.req.param("id");
        const db = createDb(c.env.DB);
        const partner = await readUserById(db, id);
        if (!partner || partner.role !== "donorPartner") {
            return c.json({ error: "Not found" }, 404);
        }
        const summary = await readPartnerRating(db, id);
        return c.json({
            ratingAvg: averageRating(summary.ratingSum, summary.reviewCount),
            reviewCount: summary.reviewCount,
        });
    },
);
