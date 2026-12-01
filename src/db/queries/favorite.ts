import { and, count, desc, eq, isNull } from "drizzle-orm";
import { runBatch } from "@/db/db";
import type { Database } from "@/db/db";
import { auditStatement } from "@/db/queries/auditlog";
import type { AuditEntry } from "@/db/queries/auditlog";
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

export async function listPartnerFavoriters(db: Database, partnerId: string): Promise<string[]> {
    const rows = await db
        .selectDistinct({ userId: favorite.userId })
        .from(favorite)
        .innerJoin(user, and(eq(favorite.userId, user.id), isNull(user.deletedAt)))
        .where(and(eq(favorite.partnerId, partnerId), isNull(favorite.deletedAt)));
    return rows.map((row) => row.userId);
}

export async function createFavorite(
    db: Database,
    input: { userId: string; partnerId: string; now: Date },
    audit: AuditEntry,
): Promise<Favorite> {
    const [existing] = await db
        .select({ id: favorite.id })
        .from(favorite)
        .where(and(eq(favorite.userId, input.userId), eq(favorite.partnerId, input.partnerId)));
    const id = existing?.id ?? crypto.randomUUID();
    const results = await runBatch(db, [
        db
            .insert(favorite)
            .values({
                id,
                userId: input.userId,
                partnerId: input.partnerId,
                createdAt: input.now,
            })
            .onConflictDoUpdate({
                target: [favorite.userId, favorite.partnerId],
                set: { deletedAt: null, createdAt: input.now },
            })
            .returning(),
        auditStatement(db, { ...audit, resourceId: id }, input.now),
    ]);
    return (results[0] as Favorite[])[0] as Favorite;
}

export async function deleteMyFavorite(
    db: Database,
    userId: string,
    partnerId: string,
    now: Date,
    audit: AuditEntry,
): Promise<Favorite | null> {
    const [existing] = await db
        .select({ id: favorite.id })
        .from(favorite)
        .where(
            and(
                eq(favorite.userId, userId),
                eq(favorite.partnerId, partnerId),
                isNull(favorite.deletedAt),
            ),
        );
    if (!existing) {
        return null;
    }
    const results = await runBatch(db, [
        db
            .update(favorite)
            .set({ deletedAt: now })
            .where(and(eq(favorite.id, existing.id), isNull(favorite.deletedAt)))
            .returning(),
        auditStatement(db, { ...audit, resourceId: existing.id }, now),
    ]);
    return (results[0] as Favorite[])[0] ?? null;
}
