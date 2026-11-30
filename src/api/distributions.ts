import { Hono } from "hono";
import { z } from "zod";
import {
    invalidBody,
    invalidQuery,
    pageQuerySchema,
    readJsonBody,
    serializeRow,
} from "@/api/shared";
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
import { readUserById } from "@/db/queries/user";
import { requirePermission } from "@/middleware/permission";
import { requireSession, type AuthEnv } from "@/middleware/session";

export const distributionRoutes = new Hono<AuthEnv>();

const createDistributionSchema = z.strictObject({
    listingId: z.string().min(1),
    recipientId: z.string().min(1),
    qty: z.number().int().min(1).default(1),
});

function distributionAudit(actorId: string, action: string) {
    return { actorId, action, resource: "distribution" } satisfies AuditEntry;
}

distributionRoutes.post(
    "/distributions",
    requireSession,
    requirePermission({ distribution: ["create"] }),
    async (c) => {
        const parsed = createDistributionSchema.safeParse(await readJsonBody(c));
        if (!parsed.success) {
            return c.json(invalidBody(parsed.error), 400);
        }
        const db = createDb(c.env.DB);
        const now = new Date();
        await expireStaleListings(db, now, { id: parsed.data.listingId });
        const target = await readListingById(db, parsed.data.listingId);
        if (!target) {
            return c.json({ error: "Not found" }, 404);
        }
        if (target.partnerId !== c.var.user.id) {
            return c.json({ error: "Forbidden" }, 403);
        }
        if (target.channel !== "donation") {
            return c.json({ error: "Listing is not a donation listing" }, 409);
        }
        const recipient = await readUserById(db, parsed.data.recipientId);
        if (recipient?.role !== "verifiedRecipient") {
            return c.json({ error: "Target is not a verified recipient" }, 409);
        }
        const created = await createDistribution(
            db,
            { ...parsed.data, partnerId: c.var.user.id, now },
            distributionAudit(c.var.user.id, "distribution.create"),
        );
        if (!created) {
            return c.json({ error: "Listing unavailable or out of stock" }, 409);
        }
        return c.json(serializeRow(created), 201);
    },
);

distributionRoutes.get(
    "/distributions/mine",
    requireSession,
    requirePermission({ distribution: ["list:me"] }),
    async (c) => {
        const parsed = pageQuerySchema.safeParse(c.req.query());
        if (!parsed.success) {
            return c.json(invalidQuery(parsed.error), 400);
        }
        const page = await listMyDistributions(
            createDb(c.env.DB),
            c.var.user.id,
            parsed.data.page,
            parsed.data.limit,
        );
        return c.json({ ...page, items: page.items.map(serializeRow) });
    },
);

distributionRoutes.get(
    "/distributions/incoming",
    requireSession,
    requirePermission({ distribution: ["list:incoming"] }),
    async (c) => {
        const parsed = pageQuerySchema.safeParse(c.req.query());
        if (!parsed.success) {
            return c.json(invalidQuery(parsed.error), 400);
        }
        const page = await listIncomingDistributions(
            createDb(c.env.DB),
            c.var.user.id,
            parsed.data.page,
            parsed.data.limit,
        );
        return c.json({ ...page, items: page.items.map(serializeRow) });
    },
);

distributionRoutes.get(
    "/distributions/own",
    requireSession,
    requirePermission({ distribution: ["list:own"] }),
    async (c) => {
        const parsed = pageQuerySchema.safeParse(c.req.query());
        if (!parsed.success) {
            return c.json(invalidQuery(parsed.error), 400);
        }
        const page = await listOwnDistributions(
            createDb(c.env.DB),
            c.var.user.id,
            parsed.data.page,
            parsed.data.limit,
        );
        return c.json({ ...page, items: page.items.map(serializeRow) });
    },
);

distributionRoutes.post(
    "/distributions/:id/accept",
    requireSession,
    requirePermission({ distribution: ["accept"] }),
    async (c) => {
        const id = c.req.param("id");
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
        return c.json(serializeRow(accepted));
    },
);

distributionRoutes.post(
    "/distributions/:id/pickup",
    requireSession,
    requirePermission({ distribution: ["pickup"] }),
    async (c) => {
        const id = c.req.param("id");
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
        return c.json(serializeRow(pickedUp));
    },
);

distributionRoutes.post(
    "/distributions/:id/deliver",
    requireSession,
    requirePermission({ distribution: ["deliver"] }),
    async (c) => {
        const id = c.req.param("id");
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
        return c.json(serializeRow(delivered));
    },
);

distributionRoutes.post(
    "/distributions/:id/cancel",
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
