import { and, count, desc, eq, isNull } from "drizzle-orm";
import type { Database } from "@/db/db";
import type { Paged } from "./pagination";
import { pageParams, paginate } from "./pagination";
import { favorite } from "@/db/schemas/favorite";
import { location } from "@/db/schemas/location";
import { user } from "@/db/schemas/user";

export type Favorite = typeof favorite.$inferSelect;

const favoriteListSelection = {
    id: favorite.id,
    userId: favorite.userId,
    partnerId: favorite.partnerId,
    createdAt: favorite.createdAt,
    partnerName: user.name,
    partnerImage: user.image,
    locationLat: location.lat,
    locationLng: location.lng,
    locationAddress: location.address,
};

export type FavoriteListItem = {
    id: string;
    userId: string;
    partnerId: string;
    createdAt: Date;
    partnerName: string;
    partnerImage: string | null;
    locationLat: number;
    locationLng: number;
    locationAddress: string;
};

export async function listMyFavorites(
    db: Database,
    userId: string,
    page?: number,
    limit?: number,
): Promise<Paged<FavoriteListItem>> {
    const params = pageParams(page, limit);
    const where = and(eq(favorite.userId, userId), isNull(favorite.deletedAt));
    const itemsQuery = db
        .select(favoriteListSelection)
        .from(favorite)
        .innerJoin(user, and(eq(favorite.partnerId, user.id), isNull(user.deletedAt)))
        .innerJoin(
            location,
            and(eq(location.userId, favorite.partnerId), isNull(location.deletedAt)),
        )
        .where(where)
        .orderBy(desc(favorite.createdAt))
        .limit(params.limit)
        .offset(params.offset);
    const countQuery = db.select({ count: count() }).from(favorite).where(where);
    return paginate<FavoriteListItem>(db, params, itemsQuery, countQuery);
}

export async function createFavorite(
    db: Database,
    input: { userId: string; partnerId: string; now: Date },
): Promise<Favorite> {
    const [row] = await db
        .insert(favorite)
        .values({
            id: crypto.randomUUID(),
            userId: input.userId,
            partnerId: input.partnerId,
            createdAt: input.now,
        })
        .onConflictDoUpdate({
            target: [favorite.userId, favorite.partnerId],
            set: { deletedAt: null, createdAt: input.now },
        })
        .returning();
    return row as Favorite;
}

export async function deleteMyFavorite(
    db: Database,
    userId: string,
    partnerId: string,
    now: Date,
): Promise<Favorite | null> {
    const [row] = await db
        .update(favorite)
        .set({ deletedAt: now })
        .where(
            and(
                eq(favorite.userId, userId),
                eq(favorite.partnerId, partnerId),
                isNull(favorite.deletedAt),
            ),
        )
        .returning();
    return (row as Favorite | undefined) ?? null;
}
