import { and, eq, isNull } from "drizzle-orm";
import type { Database } from "@/db/db";
import { session } from "@/db/schemas/session";
import { user } from "@/db/schemas/user";

export type User = typeof user.$inferSelect;

export async function readUserById(db: Database, id: string): Promise<User | null> {
    const [row] = await db
        .select()
        .from(user)
        .where(and(eq(user.id, id), isNull(user.deletedAt)))
        .limit(1);
    return (row as User | undefined) ?? null;
}

export async function updateLastKnownLocation(
    db: Database,
    userId: string,
    input: { lat: number; lng: number; now: Date },
): Promise<User | null> {
    const [row] = await db
        .update(user)
        .set({
            lastKnownLat: input.lat,
            lastKnownLng: input.lng,
            lastKnownAt: input.now,
            updatedAt: input.now,
        })
        .where(and(eq(user.id, userId), isNull(user.deletedAt)))
        .returning();
    return (row as User | undefined) ?? null;
}

export async function softDeleteUser(
    db: Database,
    userId: string,
    now: Date,
): Promise<User | null> {
    const [deleted] = await db.batch([
        db
            .update(user)
            .set({ deletedAt: now, updatedAt: now })
            .where(and(eq(user.id, userId), isNull(user.deletedAt)))
            .returning(),
        db.delete(session).where(eq(session.userId, userId)),
    ]);
    return (deleted[0] as User | undefined) ?? null;
}
