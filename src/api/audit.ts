import { Hono } from "hono";
import { describeRoute, validator } from "hono-openapi";
import { z } from "zod";
import { errorResponses, jsonResponse, paginated } from "@/api/openapi";
import { pageQuerySchema, serializeRow, validationHook } from "@/api/shared";
import { createDb } from "@/db/db";
import { readAuditLogs } from "@/db/queries/auditlog";
import type { AuditLog } from "@/db/queries/auditlog";
import { auditlogInsertSchema } from "@/db/schemas/auditlog";
import { requirePermission } from "@/middleware/permission";
import { requireSession, type AuthEnv } from "@/middleware/session";

export const auditRoutes = new Hono<AuthEnv>();

const auditQuerySchema = pageQuerySchema.extend({
    actorId: z.string().min(1).optional(),
    action: z.string().min(1).optional(),
    resource: z.string().min(1).optional(),
});

const auditLogSchema = auditlogInsertSchema.extend({
    resourceId: z.string().nullable(),
    metadata: z.record(z.string(), z.unknown()).nullable(),
    createdAt: z.iso.datetime(),
});

function auditBody(row: AuditLog) {
    return {
        ...serializeRow(row),
        metadata: row.metadata === null ? null : (JSON.parse(row.metadata) as unknown),
    };
}

auditRoutes.get(
    "/audit",
    describeRoute({
        tags: ["audit"],
        summary: "List audit log rows, newest first",
        description:
            "Needs `audit:read`, admin only. `actorId`, `action` and `resource` are exact-match filters; omitting all three returns every row.",
        responses: {
            200: jsonResponse("Audit log rows, newest first", paginated(auditLogSchema)),
            ...errorResponses(400, 401, 403),
        },
    }),
    requireSession,
    requirePermission({ audit: ["read"] }),
    validator("query", auditQuerySchema, validationHook),
    async (c) => {
        const { page, limit, ...filters } = c.req.valid("query");
        const result = await readAuditLogs(createDb(c.env.DB), filters, page, limit);
        return c.json({ ...result, items: result.items.map(auditBody) });
    },
);
