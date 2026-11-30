import { Hono } from "hono";
import { describeRoute, validator } from "hono-openapi";
import { z } from "zod";
import { errorResponses, jsonResponse, paginated } from "@/api/openapi";
import { pageQuerySchema, serializeRow, validationHook } from "@/api/shared";
import { createDb } from "@/db/db";
import type { AuditEntry } from "@/db/queries/auditlog";
import { createFavorite, deleteMyFavorite, listMyFavorites } from "@/db/queries/favorite";
import { readUserById } from "@/db/queries/user";
import { favoriteInsertSchema } from "@/db/schemas/favorite";
import { requirePermission } from "@/middleware/permission";
import { requireSession, type AuthEnv } from "@/middleware/session";

export const favoriteRoutes = new Hono<AuthEnv>();

const createFavoriteSchema = z.strictObject({ partnerId: z.string().min(1) });

const favoriteSchema = favoriteInsertSchema
    .extend({ createdAt: z.iso.datetime(), deletedAt: z.iso.datetime().nullable() })
    .meta({ ref: "Favorite" });

const favoriteListItemSchema = favoriteInsertSchema.omit({ deletedAt: true }).extend({
    createdAt: z.iso.datetime(),
    partnerName: z.string(),
    partnerImage: z.string().nullable(),
    locationLat: z.number(),
    locationLng: z.number(),
    locationAddress: z.string(),
});

function favoriteAudit(actorId: string, action: string) {
    return { actorId, action, resource: "favorite" } satisfies AuditEntry;
}

favoriteRoutes.get(
    "/favorites",
    describeRoute({
        tags: ["favorites"],
        summary: "List the caller's favourite partners",
        description:
            "Needs `favorite:list:me`. Lists only the caller's favourites, newest first. A partner without a live location is left out.",
        responses: {
            200: jsonResponse("A page of favourites", paginated(favoriteListItemSchema)),
            ...errorResponses(400, 401, 403),
        },
    }),
    requireSession,
    requirePermission({ favorite: ["list:me"] }),
    validator("query", pageQuerySchema, validationHook),
    async (c) => {
        const query = c.req.valid("query");
        const page = await listMyFavorites(
            createDb(c.env.DB),
            c.var.user.id,
            query.page,
            query.limit,
        );
        return c.json({ ...page, items: page.items.map(serializeRow) });
    },
);

favoriteRoutes.post(
    "/favorites",
    describeRoute({
        tags: ["favorites"],
        summary: "Mark a donor partner as favourite",
        description:
            "Needs `favorite:create`. Restores a soft-deleted pair. `409` when the target is not a live donor partner.",
        responses: {
            201: jsonResponse("The created or restored favourite", favoriteSchema),
            ...errorResponses(400, 401, 403, 409),
        },
    }),
    requireSession,
    requirePermission({ favorite: ["create"] }),
    validator("json", createFavoriteSchema, validationHook),
    async (c) => {
        const { partnerId } = c.req.valid("json");
        const db = createDb(c.env.DB);
        const partner = await readUserById(db, partnerId);
        if (partner?.role !== "donorPartner") {
            return c.json({ error: "Target is not a donor partner" }, 409);
        }
        const created = await createFavorite(
            db,
            { userId: c.var.user.id, partnerId, now: new Date() },
            favoriteAudit(c.var.user.id, "favorite.create"),
        );
        return c.json(serializeRow(created), 201);
    },
);

favoriteRoutes.delete(
    "/favorites/:partnerId",
    describeRoute({
        tags: ["favorites"],
        summary: "Unmark a favourite partner",
        description:
            "Needs `favorite:delete:me`. Only removes the caller's own favourite. `404` when the pair is not currently marked.",
        responses: {
            200: jsonResponse("The soft-deleted favourite", favoriteSchema),
            ...errorResponses(401, 403, 404),
        },
    }),
    requireSession,
    requirePermission({ favorite: ["delete:me"] }),
    async (c) => {
        const deleted = await deleteMyFavorite(
            createDb(c.env.DB),
            c.var.user.id,
            c.req.param("partnerId"),
            new Date(),
            favoriteAudit(c.var.user.id, "favorite.delete"),
        );
        if (!deleted) {
            return c.json({ error: "Not found" }, 404);
        }
        return c.json(serializeRow(deleted));
    },
);
