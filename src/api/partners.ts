import { Hono } from "hono";
import { describeRoute, validator } from "hono-openapi";
import { z } from "zod";
import { errorResponses, jsonResponse } from "@/api/openapi";
import { validationHook } from "@/api/shared";
import { createDb } from "@/db/db";
import { readUserById, updateHalalCertNumber } from "@/db/queries/user";
import { requirePermission } from "@/middleware/permission";
import { requireSession, type AuthEnv } from "@/middleware/session";

export const partnerRoutes = new Hono<AuthEnv>();

const updateHalalCertificateSchema = z.strictObject({
    number: z.string().trim().min(1).max(64).nullable(),
});

const halalCertificateSchema = z.object({ halalCertNumber: z.string().nullable() });

partnerRoutes.put(
    "/me/halal-certificate",
    describeRoute({
        tags: ["partners"],
        summary: "Set or clear the caller's halal certificate number",
        description:
            "Needs `user:update:me`. Only a `donorPartner` may call it. A string sets the number, `null` clears it.",
        responses: {
            200: jsonResponse("The stored halal certificate number", halalCertificateSchema),
            ...errorResponses(400, 401, 403),
        },
    }),
    requireSession,
    requirePermission({ user: ["update:me"] }),
    validator("json", updateHalalCertificateSchema, validationHook),
    async (c) => {
        if (c.var.user.role !== "donorPartner") {
            return c.json({ error: "Forbidden" }, 403);
        }
        const db = createDb(c.env.DB);
        const caller = await readUserById(db, c.var.user.id);
        const row = await updateHalalCertNumber(
            db,
            c.var.user.id,
            c.req.valid("json").number,
            new Date(),
            {
                actorId: c.var.user.id,
                action: "user.halalCertificate.update",
                resource: "user",
                metadata: { previous: caller?.halalCertNumber ?? null },
            },
        );
        return c.json({ halalCertNumber: row?.halalCertNumber ?? null });
    },
);
