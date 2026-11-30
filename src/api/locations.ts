import { Hono } from "hono";
import { z } from "zod";
import { invalidBody, readJsonBody, serializeRow } from "@/api/shared";
import { createDb } from "@/db/db";
import {
    listPartnerLocations,
    listRecipientLocations,
    readMyLocation,
    upsertMyLocation,
} from "@/db/queries/location";
import { requirePermission } from "@/middleware/permission";
import { requireSession, type AuthEnv } from "@/middleware/session";

export const locationRoutes = new Hono<AuthEnv>();

const upsertLocationSchema = z.strictObject({
    label: z.union([z.string().min(1), z.null()]).optional(),
    address: z.string().min(1),
    lat: z.number().min(-90).max(90),
    lng: z.number().min(-180).max(180),
});

locationRoutes.get(
    "/me/location",
    requireSession,
    requirePermission({ location: ["read:me"] }),
    async (c) => {
        const row = await readMyLocation(createDb(c.env.DB), c.var.user.id);
        if (!row) {
            return c.json({ error: "Not found" }, 404);
        }
        return c.json(serializeRow(row));
    },
);

locationRoutes.put(
    "/me/location",
    requireSession,
    requirePermission({ location: ["update:me"] }),
    async (c) => {
        const parsed = upsertLocationSchema.safeParse(await readJsonBody(c));
        if (!parsed.success) {
            return c.json(invalidBody(parsed.error), 400);
        }
        const row = await upsertMyLocation(
            createDb(c.env.DB),
            c.var.user.id,
            parsed.data,
            new Date(),
            { actorId: c.var.user.id, action: "location.update", resource: "location" },
        );
        return c.json(serializeRow(row));
    },
);

locationRoutes.get(
    "/partners/locations",
    requireSession,
    requirePermission({ location: ["list:partner"] }),
    async (c) => {
        return c.json({ items: await listPartnerLocations(createDb(c.env.DB)) });
    },
);

locationRoutes.get(
    "/recipients/locations",
    requireSession,
    requirePermission({ location: ["list:recipient"] }),
    async (c) => {
        return c.json({ items: await listRecipientLocations(createDb(c.env.DB)) });
    },
);
