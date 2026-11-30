import { eq } from "drizzle-orm";
import type { Database } from "@/db/db";
import { user } from "@/db/schemas/user";

export type User = typeof user.$inferSelect;

export async function readUserById(db: Database, id: string): Promise<User | null> {
    const [row] = await db.select().from(user).where(eq(user.id, id)).limit(1);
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
        .where(eq(user.id, userId))
        .returning();
    return (row as User | undefined) ?? null;
}
