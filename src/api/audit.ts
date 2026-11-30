import { Hono } from "hono";
import { z } from "zod";
import { invalidQuery, pageQuerySchema, serializeRow } from "@/api/shared";
import { createDb } from "@/db/db";
import { readAuditLogs } from "@/db/queries/auditlog";
import type { AuditLog } from "@/db/queries/auditlog";
import { requirePermission } from "@/middleware/permission";
import { requireSession, type AuthEnv } from "@/middleware/session";

export const auditRoutes = new Hono<AuthEnv>();

const auditQuerySchema = pageQuerySchema.extend({
    actorId: z.string().min(1).optional(),
    action: z.string().min(1).optional(),
    resource: z.string().min(1).optional(),
});

function auditBody(row: AuditLog) {
    return {
        ...serializeRow(row),
        metadata: row.metadata === null ? null : (JSON.parse(row.metadata) as unknown),
    };
}

auditRoutes.get("/audit", requireSession, requirePermission({ audit: ["read"] }), async (c) => {
    const parsed = auditQuerySchema.safeParse(c.req.query());
    if (!parsed.success) {
        return c.json(invalidQuery(parsed.error), 400);
    }
    const { page, limit, ...filters } = parsed.data;
    const result = await readAuditLogs(createDb(c.env.DB), filters, page, limit);
    return c.json({ ...result, items: result.items.map(auditBody) });
});
