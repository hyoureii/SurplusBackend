import { and, eq, isNull } from "drizzle-orm";
import { runBatch } from "@/db/db";
import type { Database } from "@/db/db";
import { auditStatement } from "@/db/queries/auditlog";
import type { AuditEntry } from "@/db/queries/auditlog";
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
    audit: AuditEntry,
): Promise<NotificationPreference> {
    const [existing] = await db
        .select({ id: notificationpreference.id })
        .from(notificationpreference)
        .where(eq(notificationpreference.userId, input.userId));
    const id = existing?.id ?? crypto.randomUUID();
    const results = await runBatch(db, [
        db
            .insert(notificationpreference)
            .values({
                id,
                userId: input.userId,
                enabled: input.enabled,
                createdAt: input.now,
                updatedAt: input.now,
            })
            .onConflictDoUpdate({
                target: notificationpreference.userId,
                set: { enabled: input.enabled, updatedAt: input.now, deletedAt: null },
            })
            .returning(),
        auditStatement(db, { ...audit, resourceId: id }, input.now),
    ]);
    return (results[0] as NotificationPreference[])[0] as NotificationPreference;
}
