import { eq } from "drizzle-orm";
import { applyD1Migrations, env } from "cloudflare:test";
import type { D1Migration } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { createDb, runBatch } from "@/db/db";
import type { Database } from "@/db/db";
import {
    browseListings,
    closeListing,
    convertListingToDonation,
    createListing,
    expireStaleListings,
    holdListingStock,
    holdListingStockStrict,
    listMyListings,
    readListingById,
    readListingDetailById,
    restoreListingStock,
    updateListing,
} from "./listing";
import { pageParams } from "./pagination";
import { auditlog } from "@/db/schemas/auditlog";
import { listing, listingInsertSchema } from "@/db/schemas/listing";
import { location } from "@/db/schemas/location";
import { user } from "@/db/schemas/user";

beforeAll(async () => {
    const migrations = (env as typeof env & { MIGRATIONS: D1Migration[] }).MIGRATIONS;
    await applyD1Migrations(env.DB, migrations);
});

const NOW = new Date("2026-06-01T10:00:00Z");
const LATER = new Date("2026-06-05T10:00:00Z");

function uniqueToken(prefix: string): string {
    return `${prefix}-${crypto.randomUUID().slice(0, 8)}`;
}

async function seedPartner(db: Database, email: string) {
    const partnerId = crypto.randomUUID();
    await db.insert(user).values({
        id: partnerId,
        name: email,
        email,
        emailVerified: true,
        role: "donorPartner",
        createdAt: NOW,
        updatedAt: NOW,
    });
    const locationId = crypto.randomUUID();
    await db.insert(location).values({
        id: locationId,
        userId: partnerId,
        address: "Jl. Test No. 1",
        lat: -6.2,
        lng: 106.8,
        createdAt: NOW,
    });
    return partnerId;
}

function audit(actorId: string, action: string) {
    return { actorId, action, resource: "discountlisting" };
}

function auditRows(db: Database, actorId: string) {
    return db.select().from(auditlog).where(eq(auditlog.actorId, actorId)).orderBy(auditlog.action);
}

async function seedListing(
    db: Database,
    partnerId: string,
    overrides: Record<string, unknown> = {},
) {
    const values = listingInsertSchema.parse({
        id: crypto.randomUUID(),
        partnerId,
        name: "Nasi box",
        title: "Nasi box malam",
        description: "Fresh nasi box",
        channel: "discount",
        originalPrice: 50000,
        discountedPrice: 20000,
        remainingQty: 5,
        safeUntil: LATER,
        halal: "certified",
        category: "prepared",
        allergens: [],
        hygienist: true,
        imageKey: "listings/img.jpg",
        createdAt: NOW,
        updatedAt: NOW,
        ...overrides,
    });
    await db.insert(listing).values(values);
    return values.id;
}

describe("browseListings", () => {
    it("returns only active, in-stock, unexpired, non-deleted listings", async () => {
        const db = createDb(env.DB);
        const token = uniqueToken("eligible");
        const partnerId = await seedPartner(db, `${token}@example.com`);
        await seedListing(db, partnerId, { title: token });
        await seedListing(db, partnerId, { title: token, status: "soldout" });
        await seedListing(db, partnerId, { title: token, remainingQty: 0 });
        await seedListing(db, partnerId, {
            title: token,
            safeUntil: new Date("2026-05-01T00:00:00Z"),
        });
        await seedListing(db, partnerId, { title: token, deletedAt: NOW });

        const result = await browseListings(db, { q: token }, 1, 20, NOW);
        expect(result.total).toBe(1);
        expect(result.items).toHaveLength(1);
        expect(result.items[0]?.partnerName).toBe(`${token}@example.com`);
        expect(result.items[0]?.locationAddress).toBe("Jl. Test No. 1");
        expect(result.items[0]?.locationLat).toBe(-6.2);
    });

    it("filters by channel, category, halal, hygienist, allergens and q", async () => {
        const db = createDb(env.DB);
        const token = uniqueToken("filters");
        const partnerId = await seedPartner(db, `${token}@example.com`);
        const donationId = await seedListing(db, partnerId, {
            title: token,
            name: "Roti manis",
            channel: "donation",
            discountedPrice: null,
            category: "bakery",
            halal: "friendly",
            allergens: ["dairy", "egg"],
            hygienist: false,
        });
        await seedListing(db, partnerId, { title: token, allergens: ["peanut"] });

        const donation = await browseListings(db, { q: token, channel: "donation" }, 1, 20, NOW);
        expect(donation.items.map((item) => item.id)).toEqual([donationId]);

        const bakery = await browseListings(db, { q: token, category: "bakery" }, 1, 20, NOW);
        expect(bakery.items.map((item) => item.id)).toEqual([donationId]);

        const halal = await browseListings(db, { q: token, halal: "friendly" }, 1, 20, NOW);
        expect(halal.total).toBe(1);

        const hygienist = await browseListings(db, { q: token, hygienist: false }, 1, 20, NOW);
        expect(hygienist.total).toBe(1);

        const dairy = await browseListings(db, { q: token, allergens: ["dairy"] }, 1, 20, NOW);
        expect(dairy.items.map((item) => item.id)).toEqual([donationId]);

        const both = await browseListings(
            db,
            { q: token, allergens: ["dairy", "egg"] },
            1,
            20,
            NOW,
        );
        expect(both.total).toBe(1);

        const byQ = await browseListings(db, { q: token }, 1, 20, NOW);
        expect(byQ.total).toBe(2);
    });

    it("sorts by newest by default and by expiring when asked", async () => {
        const db = createDb(env.DB);
        const token = uniqueToken("sort");
        const partnerId = await seedPartner(db, `${token}@example.com`);
        const first = await seedListing(db, partnerId, {
            title: token,
            createdAt: NOW,
            safeUntil: LATER,
        });
        const second = await seedListing(db, partnerId, {
            title: token,
            createdAt: new Date("2026-06-02T10:00:00Z"),
            safeUntil: new Date("2026-06-03T10:00:00Z"),
        });

        const newest = await browseListings(db, { q: token }, 1, 20, NOW);
        expect(newest.items.map((item) => item.id)).toEqual([second, first]);

        const expiring = await browseListings(db, { q: token, sort: "expiring" }, 1, 20, NOW);
        expect(expiring.items.map((item) => item.id)).toEqual([second, first]);
    });

    it("paginates with defaults, clamps the limit and returns totals", async () => {
        const db = createDb(env.DB);
        const token = uniqueToken("paging");
        const partnerId = await seedPartner(db, `${token}@example.com`);
        for (let i = 0; i < 3; i += 1) {
            await seedListing(db, partnerId, {
                title: token,
                createdAt: new Date(NOW.getTime() + i * 1000),
            });
        }

        const pageTwo = await browseListings(db, { q: token }, 2, 2, NOW);
        expect(pageTwo).toMatchObject({ total: 3, page: 2, limit: 2 });
        expect(pageTwo.items).toHaveLength(1);

        const clamped = await browseListings(db, { q: token }, 1, 100, NOW);
        expect(clamped.limit).toBe(50);

        expect(pageParams()).toEqual({ page: 1, limit: 20, offset: 0 });
    });
});

describe("listing reads", () => {
    it("returns null for missing and soft-deleted rows", async () => {
        const db = createDb(env.DB);
        const partnerId = await seedPartner(db, `${uniqueToken("reads")}@example.com`);
        const id = await seedListing(db, partnerId);
        expect((await readListingById(db, id))?.id).toBe(id);

        await db.update(listing).set({ deletedAt: NOW }).where(eq(listing.id, id));
        expect(await readListingById(db, id)).toBeNull();
        expect(await readListingById(db, "missing")).toBeNull();
    });

    it("reads the joined detail shape", async () => {
        const db = createDb(env.DB);
        const email = `${uniqueToken("detail")}@example.com`;
        const partnerId = await seedPartner(db, email);
        const id = await seedListing(db, partnerId);
        const detail = await readListingDetailById(db, id);
        expect(detail?.partnerImage).toBeNull();
        expect(detail?.partnerName).toBe(email);
        expect(detail?.imageKey).toBe("listings/img.jpg");
        expect(await readListingDetailById(db, "missing")).toBeNull();
    });

    it("lists the partner's own listings in any status", async () => {
        const db = createDb(env.DB);
        const partnerId = await seedPartner(db, `${uniqueToken("mine")}@example.com`);
        await seedListing(db, partnerId, { status: "closed" });
        await seedListing(db, partnerId);
        const mine = await listMyListings(db, partnerId);
        expect(mine.total).toBe(2);
    });
});

describe("listing writes", () => {
    it("creates and updates a listing with one audit row each", async () => {
        const db = createDb(env.DB);
        const partnerId = await seedPartner(db, `${uniqueToken("write")}@example.com`);
        const values = listingInsertSchema.parse({
            id: crypto.randomUUID(),
            partnerId,
            name: "Roti",
            title: "Roti sore",
            description: "Roti",
            channel: "discount",
            promoFormat: "flashsale",
            originalPrice: 10000,
            discountedPrice: 5000,
            remainingQty: 4,
            safeUntil: LATER,
            halal: "certified",
            category: "bakery",
            allergens: ["gluten"],
            hygienist: false,
            imageKey: "listings/roti.jpg",
            createdAt: NOW,
            updatedAt: NOW,
        });
        const created = await createListing(db, values, audit(partnerId, "listing.create"));
        expect(created.allergens).toBe('["gluten"]');

        const updated = await updateListing(
            db,
            values.id,
            { remainingQty: 0 },
            NOW,
            audit(partnerId, "listing.update"),
        );
        expect(updated?.remainingQty).toBe(0);
        expect(
            await updateListing(db, "missing", { remainingQty: 1 }, NOW, audit(partnerId, "x")),
        ).toBeNull();

        const rows = await auditRows(db, partnerId);
        expect(rows.map((row) => [row.action, row.resourceId])).toEqual([
            ["listing.create", values.id],
            ["listing.update", values.id],
        ]);
    });

    it("closes only active or soldout listings, auditing only the real close", async () => {
        const db = createDb(env.DB);
        const partnerId = await seedPartner(db, `${uniqueToken("close")}@example.com`);
        const id = await seedListing(db, partnerId);
        const closed = await closeListing(db, id, NOW, audit(partnerId, "listing.close"));
        expect(closed?.status).toBe("closed");
        expect(await closeListing(db, id, NOW, audit(partnerId, "listing.close"))).toBeNull();
        expect(await auditRows(db, partnerId)).toHaveLength(1);
    });

    it("converts an active discount listing to donation", async () => {
        const db = createDb(env.DB);
        const partnerId = await seedPartner(db, `${uniqueToken("convert")}@example.com`);
        const id = await seedListing(db, partnerId);
        const converted = await convertListingToDonation(
            db,
            id,
            NOW,
            audit(partnerId, "listing.convert"),
        );
        expect(converted?.channel).toBe("donation");
        expect(converted?.promoFormat).toBeNull();
        expect(converted?.discountedPrice).toBeNull();
        expect(converted?.convertedAt).toEqual(NOW);
        expect(
            await convertListingToDonation(db, id, NOW, audit(partnerId, "listing.convert")),
        ).toBeNull();
        expect(await auditRows(db, partnerId)).toHaveLength(1);
    });

    it("holds stock conditionally and fails instead of overselling", async () => {
        const db = createDb(env.DB);
        const partnerId = await seedPartner(db, `${uniqueToken("stock")}@example.com`);
        const id = await seedListing(db, partnerId, { remainingQty: 2 });

        expect(await holdListingStock(db, id, 1, NOW)).toEqual({ remainingQty: 1 });
        expect(await holdListingStock(db, id, 5, NOW)).toBeNull();
        await expect(runBatch(db, [holdListingStockStrict(db, id, 5, NOW)])).rejects.toThrow();
        expect(await restoreListingStock(db, id, 1, NOW)).toEqual({ remainingQty: 2 });
    });

    it("flips listings past safeUntil to expired exactly once", async () => {
        const db = createDb(env.DB);
        const partnerId = await seedPartner(db, `${uniqueToken("expiry")}@example.com`);
        const id = await seedListing(db, partnerId, { safeUntil: NOW });
        await seedListing(db, partnerId);

        const after = new Date("2026-06-01T11:00:00Z");
        expect(await expireStaleListings(db, after)).toContain(id);
        expect(await expireStaleListings(db, after)).not.toContain(id);
        const row = await readListingById(db, id);
        expect(row?.status).toBe("expired");
    });
});
