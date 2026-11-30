import { Hono } from "hono";
import { describeRoute, validator } from "hono-openapi";
import { z } from "zod";
import { errorResponses, jsonResponse } from "@/api/openapi";
import { serializeRow, validationHook } from "@/api/shared";
import { createDb } from "@/db/db";
import type { AuditEntry } from "@/db/queries/auditlog";
import {
    listMyNotificationDevices,
    readNotificationDeviceById,
    registerNotificationDevice,
    unregisterNotificationDevice,
} from "@/db/queries/notificationdevice";
import {
    readMyNotificationPreference,
    upsertMyNotificationPreference,
} from "@/db/queries/notificationpreference";
import { updateLastKnownLocation } from "@/db/queries/user";
import {
    notificationDevicePlatform,
    notificationdeviceInsertSchema,
} from "@/db/schemas/notificationdevice";
import { requirePermission } from "@/middleware/permission";
import { requireSession, type AuthEnv } from "@/middleware/session";

export const notificationRoutes = new Hono<AuthEnv>();

const registerDeviceSchema = z.strictObject({
    token: z.string().min(1),
    platform: notificationDevicePlatform,
});

const preferenceSchema = z.strictObject({ enabled: z.boolean() });

const lastKnownLocationSchema = z.strictObject({
    lat: z.number().min(-90).max(90),
    lng: z.number().min(-180).max(180),
});

const notificationDeviceSchema = notificationdeviceInsertSchema
    .extend({ createdAt: z.iso.datetime(), deletedAt: z.iso.datetime().nullable() })
    .meta({ ref: "NotificationDevice" });

const notificationDeviceListSchema = z.object({ items: z.array(notificationDeviceSchema) });

const notificationPreferenceSchema = z
    .object({ enabled: z.boolean() })
    .meta({ ref: "NotificationPreference" });

const lastKnownLocationResponseSchema = z.object({
    lastKnownLat: z.number().nullable(),
    lastKnownLng: z.number().nullable(),
    lastKnownAt: z.iso.datetime().nullable(),
});

function deviceAudit(actorId: string, action: string) {
    return { actorId, action, resource: "notificationdevice" } satisfies AuditEntry;
}

notificationRoutes.get(
    "/me/notification-devices",
    describeRoute({
        tags: ["notifications"],
        summary: "List the caller's notification devices",
        description:
            "Needs `notification:read:me`. Lists only the caller's live devices, oldest first, unpaginated.",
        responses: {
            200: jsonResponse("The caller's live devices", notificationDeviceListSchema),
            ...errorResponses(401, 403),
        },
    }),
    requireSession,
    requirePermission({ notification: ["read:me"] }),
    async (c) => {
        const rows = await listMyNotificationDevices(createDb(c.env.DB), c.var.user.id);
        return c.json({ items: rows.map(serializeRow) });
    },
);

notificationRoutes.post(
    "/me/notification-devices",
    describeRoute({
        tags: ["notifications"],
        summary: "Register a push notification device",
        description:
            "Needs `notification:register`. Upserts on the caller's `(userId, token)` pair. A re-register keeps the row id and clears `deletedAt`, and both cases return `200`.",
        responses: {
            200: jsonResponse("The registered device", notificationDeviceSchema),
            ...errorResponses(400, 401, 403),
        },
    }),
    requireSession,
    requirePermission({ notification: ["register"] }),
    validator("json", registerDeviceSchema, validationHook),
    async (c) => {
        const row = await registerNotificationDevice(
            createDb(c.env.DB),
            { ...c.req.valid("json"), userId: c.var.user.id, now: new Date() },
            deviceAudit(c.var.user.id, "notification.register"),
        );
        return c.json(serializeRow(row));
    },
);

notificationRoutes.delete(
    "/me/notification-devices/:id",
    describeRoute({
        tags: ["notifications"],
        summary: "Unregister a notification device",
        description:
            "Needs `notification:unregister`. The device must belong to the caller. `404` on a missing or already removed device, then `403` when it belongs to another user.",
        responses: {
            200: jsonResponse("The soft-deleted device", notificationDeviceSchema),
            ...errorResponses(401, 403, 404),
        },
    }),
    requireSession,
    requirePermission({ notification: ["unregister"] }),
    async (c) => {
        const id = c.req.param("id");
        const db = createDb(c.env.DB);
        const existing = await readNotificationDeviceById(db, id);
        if (!existing) {
            return c.json({ error: "Not found" }, 404);
        }
        if (existing.userId !== c.var.user.id) {
            return c.json({ error: "Forbidden" }, 403);
        }
        const removed = await unregisterNotificationDevice(
            db,
            c.var.user.id,
            id,
            new Date(),
            deviceAudit(c.var.user.id, "notification.unregister"),
        );
        if (!removed) {
            return c.json({ error: "Not found" }, 404);
        }
        return c.json(serializeRow(removed));
    },
);

notificationRoutes.get(
    "/me/notification-preference",
    describeRoute({
        tags: ["notifications"],
        summary: "Read the caller's notification preference",
        description:
            "Needs `notification:read:me`. Returns `enabled: true` when the caller has no preference yet.",
        responses: {
            200: jsonResponse("The caller's preference", notificationPreferenceSchema),
            ...errorResponses(401, 403),
        },
    }),
    requireSession,
    requirePermission({ notification: ["read:me"] }),
    async (c) => {
        const row = await readMyNotificationPreference(createDb(c.env.DB), c.var.user.id);
        return c.json({ enabled: row?.enabled ?? true });
    },
);

notificationRoutes.put(
    "/me/notification-preference",
    describeRoute({
        tags: ["notifications"],
        summary: "Set the caller's notification preference",
        description: "Needs `notification:update:me`. Upserts the caller's one preference row.",
        responses: {
            200: jsonResponse("The updated preference", notificationPreferenceSchema),
            ...errorResponses(400, 401, 403),
        },
    }),
    requireSession,
    requirePermission({ notification: ["update:me"] }),
    validator("json", preferenceSchema, validationHook),
    async (c) => {
        const row = await upsertMyNotificationPreference(
            createDb(c.env.DB),
            { userId: c.var.user.id, enabled: c.req.valid("json").enabled, now: new Date() },
            {
                actorId: c.var.user.id,
                action: "notification.preference.update",
                resource: "notificationpreference",
            },
        );
        return c.json({ enabled: row.enabled });
    },
);

notificationRoutes.put(
    "/me/last-known-location",
    describeRoute({
        tags: ["notifications"],
        summary: "Update the caller's last known location",
        description:
            "Needs `notification:update:loc`, which every authenticated role holds. Writes the caller's own last known location.",
        responses: {
            200: jsonResponse("The stored last known location", lastKnownLocationResponseSchema),
            ...errorResponses(400, 401, 403, 404),
        },
    }),
    requireSession,
    requirePermission({ notification: ["update:loc"] }),
    validator("json", lastKnownLocationSchema, validationHook),
    async (c) => {
        const row = await updateLastKnownLocation(
            createDb(c.env.DB),
            c.var.user.id,
            { ...c.req.valid("json"), now: new Date() },
            { actorId: c.var.user.id, action: "notification.location.update", resource: "user" },
        );
        if (!row) {
            return c.json({ error: "Not found" }, 404);
        }
        return c.json({
            lastKnownLat: row.lastKnownLat,
            lastKnownLng: row.lastKnownLng,
            lastKnownAt: row.lastKnownAt?.toISOString() ?? null,
        });
    },
);
