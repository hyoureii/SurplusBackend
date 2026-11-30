import { Hono } from "hono";
import { describeRoute, validator } from "hono-openapi";
import { z } from "zod";
import { errorResponses, jsonResponse } from "@/api/openapi";
import { serializeRow, validationHook } from "@/api/shared";
import { createDb } from "@/db/db";
import {
    listPartnerLocations,
    listRecipientLocations,
    readMyLocation,
    upsertMyLocation,
} from "@/db/queries/location";
import { locationInsertSchema } from "@/db/schemas/location";
import { requirePermission } from "@/middleware/permission";
import { requireSession, type AuthEnv } from "@/middleware/session";

export const locationRoutes = new Hono<AuthEnv>();

const upsertLocationSchema = z.strictObject({
    label: z.union([z.string().min(1), z.null()]).optional(),
    address: z.string().min(1),
    lat: z.number().min(-90).max(90),
    lng: z.number().min(-180).max(180),
});

const locationSchema = locationInsertSchema
    .extend({
        label: z.string().nullable(),
        createdAt: z.iso.datetime(),
        deletedAt: z.iso.datetime().nullable(),
    })
    .meta({ ref: "Location" });

const locationListSchema = z
    .object({
        items: z.array(
            locationInsertSchema
                .pick({ id: true, userId: true, address: true, lat: true, lng: true })
                .extend({ label: z.string().nullable() }),
        ),
    })
    .meta({ ref: "LocationList" });

locationRoutes.get(
    "/me/location",
    describeRoute({
        tags: ["locations"],
        summary: "Read the caller's location",
        description: "Needs `location:read:me`. Returns only the caller's own location.",
        responses: {
            200: jsonResponse("The caller's location", locationSchema),
            ...errorResponses(401, 403, 404),
        },
    }),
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
    describeRoute({
        tags: ["locations"],
        summary: "Create or update the caller's location",
        description:
            "Needs `location:update:me`. Upserts the caller's one location and returns `200` on both create and update.",
        responses: {
            200: jsonResponse("The upserted location", locationSchema),
            ...errorResponses(400, 401, 403),
        },
    }),
    requireSession,
    requirePermission({ location: ["update:me"] }),
    validator("json", upsertLocationSchema, validationHook),
    async (c) => {
        const row = await upsertMyLocation(
            createDb(c.env.DB),
            c.var.user.id,
            c.req.valid("json"),
            new Date(),
            { actorId: c.var.user.id, action: "location.update", resource: "location" },
        );
        return c.json(serializeRow(row));
    },
);

locationRoutes.get(
    "/partners/locations",
    describeRoute({
        tags: ["locations"],
        summary: "List every donor partner location",
        description: "Needs `location:list:partner`. Unpaginated, for client-side near-me.",
        responses: {
            200: jsonResponse("Every live donor partner location", locationListSchema),
            ...errorResponses(401, 403),
        },
    }),
    requireSession,
    requirePermission({ location: ["list:partner"] }),
    async (c) => {
        return c.json({ items: await listPartnerLocations(createDb(c.env.DB)) });
    },
);

locationRoutes.get(
    "/recipients/locations",
    describeRoute({
        tags: ["locations"],
        summary: "List every verified recipient location",
        description: "Needs `location:list:recipient`. Unpaginated.",
        responses: {
            200: jsonResponse("Every live verified recipient location", locationListSchema),
            ...errorResponses(401, 403),
        },
    }),
    requireSession,
    requirePermission({ location: ["list:recipient"] }),
    async (c) => {
        return c.json({ items: await listRecipientLocations(createDb(c.env.DB)) });
    },
);
