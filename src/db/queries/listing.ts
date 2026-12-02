import {
    and,
    asc,
    count,
    desc,
    eq,
    gt,
    gte,
    inArray,
    isNull,
    like,
    lt,
    or,
    sql,
} from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import type { z } from "zod";
import { runBatch } from "@/db/db";
import type { Database } from "@/db/db";
import { auditStatement } from "@/db/queries/auditlog";
import type { AuditEntry } from "@/db/queries/auditlog";
import type { Paged, PageParams } from "./pagination";
import { pageParams, paginate } from "./pagination";
import {
    listing,
    listingAllergen,
    listingCategory,
    listingChannel,
    listingHalal,
    listingInsertSchema,
    listingPromoFormat,
    listingStatus,
} from "@/db/schemas/listing";
import { location } from "@/db/schemas/location";
import { user } from "@/db/schemas/user";

export type Listing = typeof listing.$inferSelect;
export type ListingChannel = z.infer<typeof listingChannel>;
export type ListingPromoFormat = z.infer<typeof listingPromoFormat>;
export type ListingStatus = z.infer<typeof listingStatus>;
export type ListingHalal = z.infer<typeof listingHalal>;
export type ListingCategory = z.infer<typeof listingCategory>;
export type ListingAllergen = z.infer<typeof listingAllergen>;
export type ListingInsertValues = z.infer<typeof listingInsertSchema>;

const browseSelection = {
    id: listing.id,
    partnerId: listing.partnerId,
    name: listing.name,
    title: listing.title,
    description: listing.description,
    channel: listing.channel,
    promoFormat: listing.promoFormat,
    originalPrice: listing.originalPrice,
    discountedPrice: listing.discountedPrice,
    remainingQty: listing.remainingQty,
    safeUntil: listing.safeUntil,
    status: listing.status,
    halal: listing.halal,
    category: listing.category,
    allergens: listing.allergens,
    hygienist: listing.hygienist,
    note: listing.note,
    imageKey: listing.imageKey,
    convertedAt: listing.convertedAt,
    ratingSum: listing.ratingSum,
    reviewCount: listing.reviewCount,
    createdAt: listing.createdAt,
    partnerName: sql<string>`${user.name}`.as("partner_name"),
    partnerImage: user.image,
    locationLat: location.lat,
    locationLng: location.lng,
    locationAddress: location.address,
};

export type BrowseListing = {
    id: string;
    partnerId: string;
    name: string;
    title: string;
    description: string;
    channel: ListingChannel;
    promoFormat: ListingPromoFormat | null;
    originalPrice: number | null;
    discountedPrice: number | null;
    remainingQty: number;
    safeUntil: Date;
    status: ListingStatus;
    halal: ListingHalal;
    category: ListingCategory;
    allergens: string;
    hygienist: boolean;
    note: string | null;
    imageKey: string;
    convertedAt: Date | null;
    ratingSum: number;
    reviewCount: number;
    createdAt: Date;
    partnerName: string;
    partnerImage: string | null;
    locationLat: number;
    locationLng: number;
    locationAddress: string;
};

export type ListingBrowseFilters = {
    channel?: ListingChannel;
    category?: ListingCategory;
    halal?: ListingHalal;
    allergens?: ListingAllergen[];
    hygienist?: boolean;
    q?: string;
    sort?: "newest" | "expiring";
};

export type ListingUpdateValues = Partial<{
    title: string;
    description: string;
    promoFormat: ListingPromoFormat | null;
    originalPrice: number | null;
    discountedPrice: number | null;
    remainingQty: number;
    safeUntil: Date;
    halal: ListingHalal;
    category: ListingCategory;
    allergens: string;
    hygienist: boolean;
    note: string | null;
    imageKey: string;
}>;

function browseConditions(filters: ListingBrowseFilters, now: Date): SQL {
    const conditions: SQL[] = [
        eq(listing.status, "active"),
        isNull(listing.deletedAt),
        gt(listing.remainingQty, 0),
        gt(listing.safeUntil, now),
    ];
    if (filters.channel) {
        conditions.push(eq(listing.channel, filters.channel));
    }
    if (filters.category) {
        conditions.push(eq(listing.category, filters.category));
    }
    if (filters.halal) {
        conditions.push(eq(listing.halal, filters.halal));
    }
    if (filters.hygienist !== undefined) {
        conditions.push(eq(listing.hygienist, filters.hygienist));
    }
    if (filters.q) {
        const qMatch = or(
            like(listing.name, `%${filters.q}%`),
            like(listing.title, `%${filters.q}%`),
        );
        if (qMatch) {
            conditions.push(qMatch);
        }
    }
    for (const allergen of filters.allergens ?? []) {
        conditions.push(like(listing.allergens, `%"${allergen}"%`));
    }
    return and(...conditions)!;
}

export async function browseListings(
    db: Database,
    filters: ListingBrowseFilters = {},
    page?: number,
    limit?: number,
    now: Date = new Date(),
): Promise<Paged<BrowseListing>> {
    const params: PageParams = pageParams(page, limit);
    const where = browseConditions(filters, now);
    const itemsQuery = db
        .select(browseSelection)
        .from(listing)
        .innerJoin(user, and(eq(listing.partnerId, user.id), isNull(user.deletedAt)))
        .innerJoin(
            location,
            and(eq(location.userId, listing.partnerId), isNull(location.deletedAt)),
        )
        .where(where)
        .orderBy(filters.sort === "expiring" ? asc(listing.safeUntil) : desc(listing.createdAt))
        .limit(params.limit)
        .offset(params.offset);
    const countQuery = db.select({ count: count() }).from(listing).where(where);
    return paginate<BrowseListing>(db, params, itemsQuery, countQuery);
}

export async function readListingById(db: Database, id: string): Promise<Listing | null> {
    const [row] = await db
        .select()
        .from(listing)
        .where(and(eq(listing.id, id), isNull(listing.deletedAt)))
        .limit(1);
    return (row as Listing | undefined) ?? null;
}

export async function readListingDetailById(
    db: Database,
    id: string,
): Promise<BrowseListing | null> {
    const [row] = await db
        .select(browseSelection)
        .from(listing)
        .innerJoin(user, and(eq(listing.partnerId, user.id), isNull(user.deletedAt)))
        .innerJoin(
            location,
            and(eq(location.userId, listing.partnerId), isNull(location.deletedAt)),
        )
        .where(and(eq(listing.id, id), isNull(listing.deletedAt)))
        .limit(1);
    return (row as BrowseListing | undefined) ?? null;
}

export async function listMyListings(
    db: Database,
    partnerId: string,
    page?: number,
    limit?: number,
): Promise<Paged<Listing>> {
    const params = pageParams(page, limit);
    const where = and(eq(listing.partnerId, partnerId), isNull(listing.deletedAt));
    const itemsQuery = db
        .select()
        .from(listing)
        .where(where)
        .orderBy(desc(listing.createdAt))
        .limit(params.limit)
        .offset(params.offset);
    const countQuery = db.select({ count: count() }).from(listing).where(where);
    return paginate<Listing>(db, params, itemsQuery, countQuery);
}

export async function createListing(
    db: Database,
    values: ListingInsertValues,
    audit: AuditEntry,
): Promise<Listing> {
    const results = await runBatch(db, [
        db.insert(listing).values(values).returning(),
        auditStatement(db, { ...audit, resourceId: values.id }, values.createdAt),
    ]);
    return (results[0] as Listing[])[0] as Listing;
}

export async function updateListing(
    db: Database,
    id: string,
    values: ListingUpdateValues,
    now: Date,
    audit: AuditEntry,
): Promise<Listing | null> {
    const results = await runBatch(db, [
        db
            .update(listing)
            .set({ ...values, updatedAt: now })
            .where(and(eq(listing.id, id), isNull(listing.deletedAt)))
            .returning(),
        auditStatement(db, { ...audit, resourceId: id }, now),
    ]);
    return (results[0] as Listing[])[0] ?? null;
}

export async function closeListing(
    db: Database,
    id: string,
    now: Date,
    audit: AuditEntry,
): Promise<Listing | null> {
    const results = await runBatch(db, [
        db
            .update(listing)
            .set({ status: "closed", updatedAt: now })
            .where(
                and(
                    eq(listing.id, id),
                    isNull(listing.deletedAt),
                    inArray(listing.status, ["active", "soldout"]),
                ),
            )
            .returning(),
        auditStatement(db, { ...audit, resourceId: id }, now),
    ]);
    return (results[0] as Listing[])[0] ?? null;
}

export async function convertListingToDonation(
    db: Database,
    id: string,
    now: Date,
    audit: AuditEntry,
): Promise<Listing | null> {
    const results = await runBatch(db, [
        db
            .update(listing)
            .set({
                channel: "donation",
                promoFormat: null,
                discountedPrice: null,
                convertedAt: now,
                updatedAt: now,
            })
            .where(
                and(
                    eq(listing.id, id),
                    eq(listing.channel, "discount"),
                    eq(listing.status, "active"),
                    isNull(listing.deletedAt),
                ),
            )
            .returning(),
        auditStatement(db, { ...audit, resourceId: id }, now),
    ]);
    return (results[0] as Listing[])[0] ?? null;
}

export async function holdListingStock(
    db: Database,
    listingId: string,
    qty: number,
    now: Date,
): Promise<{ remainingQty: number } | null> {
    const [row] = await db
        .update(listing)
        .set({ remainingQty: sql`${listing.remainingQty} - ${qty}`, updatedAt: now })
        .where(
            and(
                eq(listing.id, listingId),
                eq(listing.status, "active"),
                isNull(listing.deletedAt),
                gte(listing.remainingQty, qty),
            ),
        )
        .returning({ remainingQty: listing.remainingQty });
    return row ?? null;
}

export function holdListingStockStrict(db: Database, listingId: string, qty: number, now: Date) {
    return db
        .update(listing)
        .set({
            remainingQty: sql`(SELECT ${listing.remainingQty} - ${qty} FROM ${listing} WHERE ${listing.id} = ${listingId} AND ${listing.status} = 'active' AND ${listing.deletedAt} IS NULL AND ${listing.remainingQty} >= ${qty})`,
            updatedAt: now,
        })
        .where(eq(listing.id, listingId))
        .returning({ remainingQty: listing.remainingQty });
}

export function restoreListingStockStatement(
    db: Database,
    listingId: string,
    qty: number,
    now: Date,
    guard?: SQL,
) {
    const conditions: SQL[] = [eq(listing.id, listingId), isNull(listing.deletedAt)];
    if (guard) {
        conditions.push(guard);
    }
    return db
        .update(listing)
        .set({ remainingQty: sql`${listing.remainingQty} + ${qty}`, updatedAt: now })
        .where(and(...conditions))
        .returning({ remainingQty: listing.remainingQty });
}

export async function restoreListingStock(
    db: Database,
    listingId: string,
    qty: number,
    now: Date,
): Promise<{ remainingQty: number } | null> {
    const rows = await restoreListingStockStatement(db, listingId, qty, now);
    return rows[0] ?? null;
}

export type ListingExpiryFilter = {
    id?: string;
    partnerId?: string;
};

export async function expireStaleListings(
    db: Database,
    now: Date,
    filter: ListingExpiryFilter = {},
): Promise<string[]> {
    const conditions: SQL[] = [
        eq(listing.status, "active"),
        lt(listing.safeUntil, now),
        isNull(listing.deletedAt),
    ];
    if (filter.id) {
        conditions.push(eq(listing.id, filter.id));
    }
    if (filter.partnerId) {
        conditions.push(eq(listing.partnerId, filter.partnerId));
    }
    const rows = await db
        .update(listing)
        .set({ status: "expired", updatedAt: now })
        .where(and(...conditions))
        .returning({ id: listing.id });
    return rows.map((row) => row.id);
}
