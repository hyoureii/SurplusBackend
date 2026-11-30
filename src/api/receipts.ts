import { Hono } from "hono";
import { invalidQuery, pageQuerySchema, serializeRow } from "@/api/shared";
import { createDb } from "@/db/db";
import { listPartnerReceipts, readMyReceipts } from "@/db/queries/receipt";
import { requirePermission } from "@/middleware/permission";
import { requireSession, type AuthEnv } from "@/middleware/session";

export const receiptRoutes = new Hono<AuthEnv>();

receiptRoutes.get(
    "/receipts",
    requireSession,
    requirePermission({ receipt: ["read:me"] }),
    async (c) => {
        const parsed = pageQuerySchema.safeParse(c.req.query());
        if (!parsed.success) {
            return c.json(invalidQuery(parsed.error), 400);
        }
        const page = await readMyReceipts(
            createDb(c.env.DB),
            c.var.user.id,
            parsed.data.page,
            parsed.data.limit,
        );
        return c.json({ ...page, items: page.items.map(serializeRow) });
    },
);

receiptRoutes.get(
    "/receipts/partner",
    requireSession,
    requirePermission({ receipt: ["read:partner"] }),
    async (c) => {
        const parsed = pageQuerySchema.safeParse(c.req.query());
        if (!parsed.success) {
            return c.json(invalidQuery(parsed.error), 400);
        }
        const page = await listPartnerReceipts(
            createDb(c.env.DB),
            c.var.user.id,
            parsed.data.page,
            parsed.data.limit,
        );
        return c.json({ ...page, items: page.items.map(serializeRow) });
    },
);
