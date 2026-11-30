import { Hono } from "hono";
import { describeRoute, validator } from "hono-openapi";
import { z } from "zod";
import { errorResponses, jsonResponse, paginated } from "@/api/openapi";
import { pageQuerySchema, serializeRow, validationHook } from "@/api/shared";
import { createDb } from "@/db/db";
import { listPartnerReceipts, readMyReceipts } from "@/db/queries/receipt";
import { receiptInsertSchema } from "@/db/schemas/receipt";
import { requirePermission } from "@/middleware/permission";
import { requireSession, type AuthEnv } from "@/middleware/session";

export const receiptRoutes = new Hono<AuthEnv>();

const receiptSchema = receiptInsertSchema
    .extend({
        issuedAt: z.iso.datetime(),
        createdAt: z.iso.datetime(),
        deletedAt: z.iso.datetime().nullable(),
    })
    .meta({ ref: "Receipt" });

receiptRoutes.get(
    "/receipts",
    describeRoute({
        tags: ["receipts"],
        summary: "List the caller's own receipts",
        description: "Needs `receipt:read:me`. Returns only receipts the caller ordered.",
        responses: {
            200: jsonResponse("Receipts, newest first", paginated(receiptSchema)),
            ...errorResponses(400, 401, 403),
        },
    }),
    requireSession,
    requirePermission({ receipt: ["read:me"] }),
    validator("query", pageQuerySchema, validationHook),
    async (c) => {
        const query = c.req.valid("query");
        const page = await readMyReceipts(
            createDb(c.env.DB),
            c.var.user.id,
            query.page,
            query.limit,
        );
        return c.json({ ...page, items: page.items.map(serializeRow) });
    },
);

receiptRoutes.get(
    "/receipts/partner",
    describeRoute({
        tags: ["receipts"],
        summary: "List receipts for the partner's own listings",
        description:
            "Needs `receipt:read:partner`. Returns only receipts of listings the caller owns.",
        responses: {
            200: jsonResponse("Receipts, newest first", paginated(receiptSchema)),
            ...errorResponses(400, 401, 403),
        },
    }),
    requireSession,
    requirePermission({ receipt: ["read:partner"] }),
    validator("query", pageQuerySchema, validationHook),
    async (c) => {
        const query = c.req.valid("query");
        const page = await listPartnerReceipts(
            createDb(c.env.DB),
            c.var.user.id,
            query.page,
            query.limit,
        );
        return c.json({ ...page, items: page.items.map(serializeRow) });
    },
);
