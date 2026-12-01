import { and, asc, eq, isNull } from "drizzle-orm";
import { runBatch } from "@/db/db";
import type { Database } from "@/db/db";
import { auditStatement } from "@/db/queries/auditlog";
import type { AuditEntry } from "@/db/queries/auditlog";
import { notificationDevicePlatform, notificationdevice } from "@/db/schemas/notificationdevice";
import type { z } from "zod";

export type NotificationDevice = typeof notificationdevice.$inferSelect;
export type NotificationDevicePlatform = z.infer<typeof notificationDevicePlatform>;

export async function listMyNotificationDevices(
    db: Database,
    userId: string,
): Promise<NotificationDevice[]> {
    return (await db
        .select()
        .from(notificationdevice)
        .where(and(eq(notificationdevice.userId, userId), isNull(notificationdevice.deletedAt)))
        .orderBy(asc(notificationdevice.createdAt))) as NotificationDevice[];
}

export async function readNotificationDeviceById(
    db: Database,
    id: string,
): Promise<NotificationDevice | null> {
    const [row] = await db
        .select()
        .from(notificationdevice)
        .where(and(eq(notificationdevice.id, id), isNull(notificationdevice.deletedAt)))
        .limit(1);
    return (row as NotificationDevice | undefined) ?? null;
}

export async function registerNotificationDevice(
    db: Database,
    input: { userId: string; token: string; platform: NotificationDevicePlatform; now: Date },
    audit: AuditEntry,
): Promise<NotificationDevice> {
    const [existing] = await db
        .select({ id: notificationdevice.id })
        .from(notificationdevice)
        .where(
            and(
                eq(notificationdevice.userId, input.userId),
                eq(notificationdevice.token, input.token),
            ),
        );
    const id = existing?.id ?? crypto.randomUUID();
    const results = await runBatch(db, [
        db
            .insert(notificationdevice)
            .values({
                id,
                userId: input.userId,
                token: input.token,
                platform: input.platform,
                createdAt: input.now,
            })
            .onConflictDoUpdate({
                target: [notificationdevice.userId, notificationdevice.token],
                set: { platform: input.platform, deletedAt: null },
            })
            .returning(),
        auditStatement(db, { ...audit, resourceId: id }, input.now),
    ]);
    return (results[0] as NotificationDevice[])[0] as NotificationDevice;
}

export async function softDeleteNotificationDeviceByToken(
    db: Database,
    token: string,
    now: Date,
): Promise<void> {
    await db
        .update(notificationdevice)
        .set({ deletedAt: now })
        .where(and(eq(notificationdevice.token, token), isNull(notificationdevice.deletedAt)));
}

export async function unregisterNotificationDevice(
    db: Database,
    userId: string,
    id: string,
    now: Date,
    audit: AuditEntry,
): Promise<NotificationDevice | null> {
    const results = await runBatch(db, [
        db
            .update(notificationdevice)
            .set({ deletedAt: now })
            .where(
                and(
                    eq(notificationdevice.id, id),
                    eq(notificationdevice.userId, userId),
                    isNull(notificationdevice.deletedAt),
                ),
            )
            .returning(),
        auditStatement(db, { ...audit, resourceId: id }, now),
    ]);
    return (results[0] as NotificationDevice[])[0] ?? null;
}
