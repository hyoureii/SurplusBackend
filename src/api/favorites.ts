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
import { createFavorite, deleteMyFavorite, listMyFavorites } from "@/db/queries/favorite";
import { readUserById } from "@/db/queries/user";
import { requirePermission } from "@/middleware/permission";
import { requireSession, type AuthEnv } from "@/middleware/session";

export const favoriteRoutes = new Hono<AuthEnv>();

const createFavoriteSchema = z.strictObject({ partnerId: z.string().min(1) });

function favoriteAudit(actorId: string, action: string) {
    return { actorId, action, resource: "favorite" } satisfies AuditEntry;
}

favoriteRoutes.get(
    "/favorites",
    requireSession,
    requirePermission({ favorite: ["list:me"] }),
    async (c) => {
        const parsed = pageQuerySchema.safeParse(c.req.query());
        if (!parsed.success) {
            return c.json(invalidQuery(parsed.error), 400);
        }
        const page = await listMyFavorites(
            createDb(c.env.DB),
            c.var.user.id,
            parsed.data.page,
            parsed.data.limit,
        );
        return c.json({ ...page, items: page.items.map(serializeRow) });
    },
);

favoriteRoutes.post(
    "/favorites",
    requireSession,
    requirePermission({ favorite: ["create"] }),
    async (c) => {
        const parsed = createFavoriteSchema.safeParse(await readJsonBody(c));
        if (!parsed.success) {
            return c.json(invalidBody(parsed.error), 400);
        }
        const db = createDb(c.env.DB);
        const partner = await readUserById(db, parsed.data.partnerId);
        if (partner?.role !== "donorPartner") {
            return c.json({ error: "Target is not a donor partner" }, 409);
        }
        const created = await createFavorite(
            db,
            { userId: c.var.user.id, partnerId: parsed.data.partnerId, now: new Date() },
            favoriteAudit(c.var.user.id, "favorite.create"),
        );
        return c.json(serializeRow(created), 201);
    },
);

favoriteRoutes.delete(
    "/favorites/:partnerId",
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
