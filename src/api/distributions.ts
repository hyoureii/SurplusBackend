import { Hono } from "hono";
import { describeRoute, validator } from "hono-openapi";
import { z } from "zod";
import { errorResponses, jsonResponse, paginated } from "@/api/openapi";
import { pageQuerySchema, serializeRow, validationHook } from "@/api/shared";
import { createDb } from "@/db/db";
import type { AuditEntry } from "@/db/queries/auditlog";
import {
    acceptDistribution,
    cancelDistribution,
    createDistribution,
    deliverDistribution,
    listIncomingDistributions,
    listMyDistributions,
    listOwnDistributions,
    pickupDistribution,
    readDistributionById,
} from "@/db/queries/distribution";
import { expireStaleListings, readListingById } from "@/db/queries/listing";
import { distributionInsertSchema } from "@/db/schemas/distribution";
import { readUserById } from "@/db/queries/user";
import { parseEnv } from "@/lib/env";
import { notifyUser, notifyUsers } from "@/lib/push";
import { requirePermission } from "@/middleware/permission";
import { requireSession, type AuthEnv } from "@/middleware/session";

export const distributionRoutes = new Hono<AuthEnv>();

const createDistributionSchema = z.strictObject({
    listingId: z.string().min(1),
    recipientId: z.string().min(1),
    qty: z.number().int().min(1).default(1),
});

const distributionSchema = distributionInsertSchema
    .omit({ deletedAt: true })
    .extend({
        volunteerId: z.string().nullable(),
        acceptedAt: z.iso.datetime().nullable(),
        pickedUpAt: z.iso.datetime().nullable(),
        deliveredAt: z.iso.datetime().nullable(),
        reviewId: z.string().nullable(),
        createdAt: z.iso.datetime(),
    })
    .meta({ ref: "Distribution" });

const distributionPageSchema = paginated(distributionSchema);

function distributionAudit(actorId: string, action: string) {
    return { actorId, action, resource: "distribution" } satisfies AuditEntry;
}

distributionRoutes.post(
    "/distributions",
    describeRoute({
        tags: ["distributions"],
        summary: "Open a distribution from a donation listing",
        description:
            "Needs `distribution:create`, which only donorPartner holds. Only the listing's owner may open one. The listing must be a live donation listing with stock, and `recipientId` must be a live verifiedRecipient.",
        responses: {
            201: jsonResponse("The opened distribution", distributionSchema),
            ...errorResponses(400, 401, 403, 404, 409),
        },
    }),
    requireSession,
    requirePermission({ distribution: ["create"] }),
    validator("json", createDistributionSchema, validationHook),
    async (c) => {
        const body = c.req.valid("json");
        const env = parseEnv(c.env);
        const db = createDb(c.env.DB);
        const now = new Date();
        await expireStaleListings(db, now, { id: body.listingId });
        const target = await readListingById(db, body.listingId);
        if (!target) {
            return c.json({ error: "Not found" }, 404);
        }
        if (target.partnerId !== c.var.user.id) {
            return c.json({ error: "Forbidden" }, 403);
        }
        if (target.channel !== "donation") {
            return c.json({ error: "Listing is not a donation listing" }, 409);
        }
        const recipient = await readUserById(db, body.recipientId);
        if (recipient?.role !== "verifiedRecipient") {
            return c.json({ error: "Target is not a verified recipient" }, 409);
        }
        const created = await createDistribution(
            db,
            { ...body, partnerId: c.var.user.id, now },
            distributionAudit(c.var.user.id, "distribution.create"),
        );
        if (!created) {
            return c.json({ error: "Listing unavailable or out of stock" }, 409);
        }
        await notifyUser(db, c.executionCtx, env, created.recipientId, {
            type: "distribution.created",
            distributionId: created.id,
        });
        return c.json(serializeRow(created), 201);
    },
);

distributionRoutes.get(
    "/distributions/mine",
    describeRoute({
        tags: ["distributions"],
        summary: "List the volunteer's accepted deliveries",
        description:
            "Needs `distribution:list:me`, which only volunteer holds. Returns the distributions the caller is the assigned volunteer of, newest first.",
        responses: {
            200: jsonResponse("A page of the volunteer's deliveries", distributionPageSchema),
            ...errorResponses(400, 401, 403),
        },
    }),
    requireSession,
    requirePermission({ distribution: ["list:me"] }),
    validator("query", pageQuerySchema, validationHook),
    async (c) => {
        const query = c.req.valid("query");
        const page = await listMyDistributions(
            createDb(c.env.DB),
            c.var.user.id,
            query.page,
            query.limit,
        );
        return c.json({ ...page, items: page.items.map(serializeRow) });
    },
);

distributionRoutes.get(
    "/distributions/incoming",
    describeRoute({
        tags: ["distributions"],
        summary: "List the recipient's incoming deliveries",
        description:
            "Needs `distribution:list:incoming`, which only verifiedRecipient holds. Returns the distributions addressed to the caller, newest first.",
        responses: {
            200: jsonResponse(
                "A page of the recipient's incoming deliveries",
                distributionPageSchema,
            ),
            ...errorResponses(400, 401, 403),
        },
    }),
    requireSession,
    requirePermission({ distribution: ["list:incoming"] }),
    validator("query", pageQuerySchema, validationHook),
    async (c) => {
        const query = c.req.valid("query");
        const page = await listIncomingDistributions(
            createDb(c.env.DB),
            c.var.user.id,
            query.page,
            query.limit,
        );
        return c.json({ ...page, items: page.items.map(serializeRow) });
    },
);

distributionRoutes.get(
    "/distributions/own",
    describeRoute({
        tags: ["distributions"],
        summary: "List the partner's opened distributions",
        description:
            "Needs `distribution:list:own`, which only donorPartner holds. Returns the distributions the caller opened, newest first.",
        responses: {
            200: jsonResponse("A page of the partner's distributions", distributionPageSchema),
            ...errorResponses(400, 401, 403),
        },
    }),
    requireSession,
    requirePermission({ distribution: ["list:own"] }),
    validator("query", pageQuerySchema, validationHook),
    async (c) => {
        const query = c.req.valid("query");
        const page = await listOwnDistributions(
            createDb(c.env.DB),
            c.var.user.id,
            query.page,
            query.limit,
        );
        return c.json({ ...page, items: page.items.map(serializeRow) });
    },
);

distributionRoutes.post(
    "/distributions/:id/accept",
    describeRoute({
        tags: ["distributions"],
        summary: "Accept an open distribution",
        description:
            "Needs `distribution:accept`, which only volunteer holds. Any volunteer may take an `open` distribution, which sets `volunteerId` and `acceptedAt`.",
        responses: {
            200: jsonResponse("The accepted distribution", distributionSchema),
            ...errorResponses(401, 403, 404, 409),
        },
    }),
    requireSession,
    requirePermission({ distribution: ["accept"] }),
    async (c) => {
        const id = c.req.param("id");
        const env = parseEnv(c.env);
        const db = createDb(c.env.DB);
        if (!(await readDistributionById(db, id))) {
            return c.json({ error: "Not found" }, 404);
        }
        const accepted = await acceptDistribution(
            db,
            id,
            c.var.user.id,
            new Date(),
            distributionAudit(c.var.user.id, "distribution.accept"),
        );
        if (!accepted) {
            return c.json({ error: "Distribution is not open" }, 409);
        }
        await notifyUsers(db, c.executionCtx, env, [accepted.partnerId, accepted.recipientId], {
            type: "distribution.accepted",
            distributionId: accepted.id,
        });
        return c.json(serializeRow(accepted));
    },
);

distributionRoutes.post(
    "/distributions/:id/pickup",
    describeRoute({
        tags: ["distributions"],
        summary: "Mark a distribution as picked up",
        description:
            "Needs `distribution:pickup`, which only volunteer holds. Only the assigned volunteer, from `accepted`, which sets `pickedUpAt`.",
        responses: {
            200: jsonResponse("The picked up distribution", distributionSchema),
            ...errorResponses(401, 403, 404, 409),
        },
    }),
    requireSession,
    requirePermission({ distribution: ["pickup"] }),
    async (c) => {
        const id = c.req.param("id");
        const env = parseEnv(c.env);
        const db = createDb(c.env.DB);
        const existing = await readDistributionById(db, id);
        if (!existing) {
            return c.json({ error: "Not found" }, 404);
        }
        if (existing.volunteerId !== c.var.user.id) {
            return c.json({ error: "Forbidden" }, 403);
        }
        const pickedUp = await pickupDistribution(
            db,
            id,
            c.var.user.id,
            new Date(),
            distributionAudit(c.var.user.id, "distribution.pickup"),
        );
        if (!pickedUp) {
            return c.json({ error: "Distribution is not accepted" }, 409);
        }
        await notifyUsers(db, c.executionCtx, env, [pickedUp.partnerId, pickedUp.recipientId], {
            type: "distribution.pickedup",
            distributionId: pickedUp.id,
        });
        return c.json(serializeRow(pickedUp));
    },
);

distributionRoutes.post(
    "/distributions/:id/deliver",
    describeRoute({
        tags: ["distributions"],
        summary: "Mark a distribution as delivered",
        description:
            "Needs `distribution:deliver`, which only volunteer holds. Only the assigned volunteer, from `pickedup`, which sets `deliveredAt`.",
        responses: {
            200: jsonResponse("The delivered distribution", distributionSchema),
            ...errorResponses(401, 403, 404, 409),
        },
    }),
    requireSession,
    requirePermission({ distribution: ["deliver"] }),
    async (c) => {
        const id = c.req.param("id");
        const env = parseEnv(c.env);
        const db = createDb(c.env.DB);
        const existing = await readDistributionById(db, id);
        if (!existing) {
            return c.json({ error: "Not found" }, 404);
        }
        if (existing.volunteerId !== c.var.user.id) {
            return c.json({ error: "Forbidden" }, 403);
        }
        const delivered = await deliverDistribution(
            db,
            id,
            c.var.user.id,
            new Date(),
            distributionAudit(c.var.user.id, "distribution.deliver"),
        );
        if (!delivered) {
            return c.json({ error: "Distribution is not picked up" }, 409);
        }
        await notifyUsers(db, c.executionCtx, env, [delivered.partnerId, delivered.recipientId], {
            type: "distribution.delivered",
            distributionId: delivered.id,
        });
        return c.json(serializeRow(delivered));
    },
);

distributionRoutes.post(
    "/distributions/:id/cancel",
    describeRoute({
        tags: ["distributions"],
        summary: "Cancel a distribution and restore stock",
        description:
            "Needs `distribution:cancel`, which only donorPartner holds. Only the owning partner, from `open` or `accepted`, and the held stock returns to the listing.",
        responses: {
            200: jsonResponse("The cancelled distribution", distributionSchema),
            ...errorResponses(401, 403, 404, 409),
        },
    }),
    requireSession,
    requirePermission({ distribution: ["cancel"] }),
    async (c) => {
        const id = c.req.param("id");
        const db = createDb(c.env.DB);
        const now = new Date();
        const existing = await readDistributionById(db, id);
        if (!existing) {
            return c.json({ error: "Not found" }, 404);
        }
        if (existing.partnerId !== c.var.user.id) {
            return c.json({ error: "Forbidden" }, 403);
        }
        await expireStaleListings(db, now, { id: existing.listingId });
        const cancelled = await cancelDistribution(
            db,
            id,
            c.var.user.id,
            now,
            distributionAudit(c.var.user.id, "distribution.cancel"),
        );
        if (!cancelled) {
            return c.json({ error: "Distribution is not open or accepted" }, 409);
        }
        return c.json(serializeRow(cancelled));
    },
);
