import { Hono } from "hono";
import { z } from "zod";
import { invalidBody, readJsonBody, serializeRow } from "@/api/shared";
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
import { notificationDevicePlatform } from "@/db/schemas/notificationdevice";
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

function deviceAudit(actorId: string, action: string) {
    return { actorId, action, resource: "notificationdevice" } satisfies AuditEntry;
}

notificationRoutes.get(
    "/me/notification-devices",
    requireSession,
    requirePermission({ notification: ["read:me"] }),
    async (c) => {
        const rows = await listMyNotificationDevices(createDb(c.env.DB), c.var.user.id);
        return c.json({ items: rows.map(serializeRow) });
    },
);

notificationRoutes.post(
    "/me/notification-devices",
    requireSession,
    requirePermission({ notification: ["register"] }),
    async (c) => {
        const parsed = registerDeviceSchema.safeParse(await readJsonBody(c));
        if (!parsed.success) {
            return c.json(invalidBody(parsed.error), 400);
        }
        const row = await registerNotificationDevice(
            createDb(c.env.DB),
            { ...parsed.data, userId: c.var.user.id, now: new Date() },
            deviceAudit(c.var.user.id, "notification.register"),
        );
        return c.json(serializeRow(row));
    },
);

notificationRoutes.delete(
    "/me/notification-devices/:id",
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
    requireSession,
    requirePermission({ notification: ["read:me"] }),
    async (c) => {
        const row = await readMyNotificationPreference(createDb(c.env.DB), c.var.user.id);
        return c.json({ enabled: row?.enabled ?? true });
    },
);

notificationRoutes.put(
    "/me/notification-preference",
    requireSession,
    requirePermission({ notification: ["update:me"] }),
    async (c) => {
        const parsed = preferenceSchema.safeParse(await readJsonBody(c));
        if (!parsed.success) {
            return c.json(invalidBody(parsed.error), 400);
        }
        const row = await upsertMyNotificationPreference(
            createDb(c.env.DB),
            { userId: c.var.user.id, enabled: parsed.data.enabled, now: new Date() },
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
    requireSession,
    requirePermission({ notification: ["update:loc"] }),
    async (c) => {
        const parsed = lastKnownLocationSchema.safeParse(await readJsonBody(c));
        if (!parsed.success) {
            return c.json(invalidBody(parsed.error), 400);
        }
        const row = await updateLastKnownLocation(
            createDb(c.env.DB),
            c.var.user.id,
            { ...parsed.data, now: new Date() },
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
