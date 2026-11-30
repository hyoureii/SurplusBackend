import { and, eq, isNull } from "drizzle-orm";
import type { Database } from "@/db/db";
import { notificationpreference } from "@/db/schemas/notificationpreference";

export type NotificationPreference = typeof notificationpreference.$inferSelect;

export async function readMyNotificationPreference(
    db: Database,
    userId: string,
): Promise<NotificationPreference | null> {
    const [row] = await db
        .select()
        .from(notificationpreference)
        .where(
            and(
                eq(notificationpreference.userId, userId),
                isNull(notificationpreference.deletedAt),
            ),
        )
        .limit(1);
    return (row as NotificationPreference | undefined) ?? null;
}

export async function upsertMyNotificationPreference(
    db: Database,
    input: { userId: string; enabled: boolean; now: Date },
): Promise<NotificationPreference> {
    const [row] = await db
        .insert(notificationpreference)
        .values({
            id: crypto.randomUUID(),
            userId: input.userId,
            enabled: input.enabled,
            createdAt: input.now,
            updatedAt: input.now,
        })
        .onConflictDoUpdate({
            target: notificationpreference.userId,
            set: { enabled: input.enabled, updatedAt: input.now },
        })
        .returning();
    return row as NotificationPreference;
}
