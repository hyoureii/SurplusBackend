import { and, asc, eq, isNull } from "drizzle-orm";
import type { Database } from "@/db/db";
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

export async function registerNotificationDevice(
    db: Database,
    input: { userId: string; token: string; platform: NotificationDevicePlatform; now: Date },
): Promise<NotificationDevice> {
    const [row] = await db
        .insert(notificationdevice)
        .values({
            id: crypto.randomUUID(),
            userId: input.userId,
            token: input.token,
            platform: input.platform,
            createdAt: input.now,
        })
        .onConflictDoUpdate({
            target: [notificationdevice.userId, notificationdevice.token],
            set: { platform: input.platform, deletedAt: null },
        })
        .returning();
    return row as NotificationDevice;
}

export async function unregisterNotificationDevice(
    db: Database,
    userId: string,
    id: string,
    now: Date,
): Promise<NotificationDevice | null> {
    const [row] = await db
        .update(notificationdevice)
        .set({ deletedAt: now })
        .where(
            and(
                eq(notificationdevice.id, id),
                eq(notificationdevice.userId, userId),
                isNull(notificationdevice.deletedAt),
            ),
        )
        .returning();
    return (row as NotificationDevice | undefined) ?? null;
}
