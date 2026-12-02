import { eq } from "drizzle-orm";
import { applyD1Migrations, env } from "cloudflare:test";
import type { D1Migration } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { createDb, runBatch } from "@/db/db";
import type { Database } from "@/db/db";
import { readDonationQuotaForDay, utcDay } from "./donationquota";
import { readPinByReservationId, readReservationPinState } from "./pin";
import { hashPin } from "@/lib/pin";
import {
    cancelReservation,
    completeValidatedReservation,
    createDiscountReservation,
    createDonationReservation,
    expireStaleReservations,
    listPartnerReservations,
    readMyReservations,
    readReservationById,
    readReservationDetailById,
    recordFailedPinAttempt,
    unlockReservationPin,
} from "./reservation";
import { auditlog } from "@/db/schemas/auditlog";
import { listing, listingInsertSchema } from "@/db/schemas/listing";
import { location } from "@/db/schemas/location";
import { reservation } from "@/db/schemas/reservation";
import { user } from "@/db/schemas/user";

beforeAll(async () => {
    const migrations = (env as typeof env & { MIGRATIONS: D1Migration[] }).MIGRATIONS;
    await applyD1Migrations(env.DB, migrations);
});

const NOW = new Date("2026-06-01T10:00:00Z");
const PIN_SECRET = "test-pin-secret";
const LATER = new Date("2026-06-05T10:00:00Z");

function uniqueToken(prefix: string): string {
    return `${prefix}-${crypto.randomUUID().slice(0, 8)}`;
}

async function seedUser(db: Database, role?: string) {
    const userId = crypto.randomUUID();
    await db.insert(user).values({
        id: userId,
        name: `user-${userId.slice(0, 6)}`,
        email: `${userId}@example.com`,
        emailVerified: true,
        role: role ?? null,
        createdAt: NOW,
        updatedAt: NOW,
    });
    return userId;
}

async function seedPartnerWithListing(db: Database, overrides: Record<string, unknown> = {}) {
    const partnerId = await seedUser(db, "donorPartner");
    const locationId = crypto.randomUUID();
    await db.insert(location).values({
        id: locationId,
        userId: partnerId,
        address: "Jl. Mitra No. 1",
        lat: -6.2,
        lng: 106.8,
        createdAt: NOW,
    });
    const values = listingInsertSchema.parse({
        id: crypto.randomUUID(),
        partnerId,
        name: "Nasi box",
        title: uniqueToken("listing"),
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
    return { partnerId, listingId: values.id, locationId, title: values.title };
}

function audit(actorId: string, action: string) {
    return { actorId, action, resource: "reservation" };
}

function auditActions(db: Database, resourceId: string) {
    return db
        .select({ action: auditlog.action })
        .from(auditlog)
        .where(eq(auditlog.resourceId, resourceId))
        .then((rows) => rows.map((row) => row.action).sort());
}

async function readListingQty(db: Database, listingId: string) {
    const [row] = await db
        .select({ remainingQty: listing.remainingQty })
        .from(listing)
        .where(eq(listing.id, listingId));
    return row?.remainingQty;
}

describe("createReservation", () => {
    it("creates a discount reservation: holds stock, snapshots location, DS code, pending", async () => {
        const db = createDb(env.DB);
        const consumerId = await seedUser(db);
        const { listingId } = await seedPartnerWithListing(db);
        const before = await readListingQty(db, listingId);

        const created = await createDiscountReservation(
            db,
            {
                listingId,
                consumerId,
                qty: 2,
                now: NOW,
            },
            audit(consumerId, "reservation.create"),
        );
        expect(created?.status).toBe("pending");
        expect(created?.orderCode).toMatch(/^DS-\d{4}$/);
        expect(created?.totalPrice).toBe(40000);
        expect(created?.pickupBy).toEqual(LATER);
        expect(await readListingQty(db, listingId)).toBe((before ?? 0) - 2);
        expect(await auditActions(db, created?.id ?? "")).toEqual(["reservation.create"]);
    });

    it("rejects a pickupBy later than safeUntil and creates on an unknown listing", async () => {
        const db = createDb(env.DB);
        const consumerId = await seedUser(db);
        const { listingId } = await seedPartnerWithListing(db);

        const created = await createDiscountReservation(
            db,
            {
                listingId,
                consumerId,
                qty: 1,
                pickupBy: new Date("2026-06-09T10:00:00Z"),
                now: NOW,
            },
            audit(consumerId, "reservation.create"),
        );
        expect(created?.pickupBy).toEqual(LATER);
        expect(
            await createDiscountReservation(
                db,
                {
                    listingId: "missing",
                    consumerId,
                    qty: 1,
                    now: NOW,
                },
                audit(consumerId, "reservation.create"),
            ),
        ).toBeNull();
    });

    it("creates a donation reservation: auto-confirm, DN code, quota, hashed pin", async () => {
        const db = createDb(env.DB);
        const recipientId = await seedUser(db, "verifiedRecipient");
        const { listingId } = await seedPartnerWithListing(db, {
            channel: "donation",
            discountedPrice: null,
        });
        const before = await readListingQty(db, listingId);

        const created = await createDonationReservation(
            db,
            {
                listingId,
                consumerId: recipientId,
                qty: 1,
                pinHash: await hashPin(PIN_SECRET, "123456"),
                now: NOW,
            },
            audit(recipientId, "reservation.create"),
        );
        expect(created?.status).toBe("confirmed");
        expect(created?.orderCode).toMatch(/^DN-\d{4}$/);
        expect(created?.totalPrice).toBe(0);
        expect(await readListingQty(db, listingId)).toBe((before ?? 0) - 1);

        const quota = await readDonationQuotaForDay(db, recipientId, utcDay(NOW));
        expect(quota?.used).toBe(1);

        if (!created) {
            throw new Error("seed failed");
        }
        const pinRow = await readPinByReservationId(db, created.id);
        expect(pinRow?.pinHash).toBe(await hashPin(PIN_SECRET, "123456"));
        expect(pinRow?.locked).toBe(false);
    });

    it("fails atomically on stock out: no reservation, no quota use", async () => {
        const db = createDb(env.DB);
        const recipientId = await seedUser(db, "verifiedRecipient");
        const { listingId } = await seedPartnerWithListing(db, {
            channel: "donation",
            discountedPrice: null,
            remainingQty: 1,
        });

        const created = await createDonationReservation(
            db,
            {
                listingId,
                consumerId: recipientId,
                qty: 2,
                pinHash: await hashPin(PIN_SECRET, "123456"),
                now: NOW,
            },
            audit(recipientId, "reservation.create"),
        );
        expect(created).toBeNull();
        expect(await readListingQty(db, listingId)).toBe(1);
        expect(await readDonationQuotaForDay(db, recipientId, utcDay(NOW))).toBeNull();
        expect(await db.select().from(auditlog).where(eq(auditlog.actorId, recipientId))).toEqual(
            [],
        );
    });

    it("fails atomically when the daily quota is exhausted", async () => {
        const db = createDb(env.DB);
        const recipientId = await seedUser(db, "verifiedRecipient");
        const { listingId } = await seedPartnerWithListing(db, {
            channel: "donation",
            discountedPrice: null,
        });
        const day = utcDay(NOW);
        const { donationquota } = await import("@/db/schemas/donationquota");
        await db.insert(donationquota).values({
            id: crypto.randomUUID(),
            userId: recipientId,
            day,
            used: 30,
            createdAt: NOW,
            updatedAt: NOW,
        });

        const created = await createDonationReservation(
            db,
            {
                listingId,
                consumerId: recipientId,
                qty: 1,
                pinHash: await hashPin(PIN_SECRET, "123456"),
                now: NOW,
            },
            audit(recipientId, "reservation.create"),
        );
        expect(created).toBeNull();
        expect(await readListingQty(db, listingId)).toBe(5);
        const quota = await readDonationQuotaForDay(db, recipientId, day);
        expect(quota?.used).toBe(30);
    });
});

describe("reservation reads", () => {
    it("reads own and partner lists paginated and hides soft-deleted rows", async () => {
        const db = createDb(env.DB);
        const consumerId = await seedUser(db);
        const { partnerId, listingId, title } = await seedPartnerWithListing(db);
        const first = await createDiscountReservation(
            db,
            {
                listingId,
                consumerId,
                qty: 1,
                now: NOW,
            },
            audit(consumerId, "reservation.create"),
        );
        const second = await createDiscountReservation(
            db,
            {
                listingId,
                consumerId,
                qty: 1,
                now: new Date(NOW.getTime() + 1000),
            },
            audit(consumerId, "reservation.create"),
        );
        if (!first || !second) {
            throw new Error("seed failed");
        }

        const mine = await readMyReservations(db, consumerId, 1, 1);
        expect(mine).toMatchObject({ total: 2, page: 1, limit: 1 });
        expect(mine.items[0]?.id).toBe(second.id);
        expect(mine.items[0]?.listingTitle).toBe(title);
        expect(mine.items[0]?.listingImageKey).toBe("listings/img.jpg");

        const partnerSide = await listPartnerReservations(db, partnerId);
        expect(partnerSide.total).toBe(2);

        await db.update(reservation).set({ deletedAt: NOW }).where(eq(reservation.id, second.id));
        expect((await readMyReservations(db, consumerId)).total).toBe(1);
        expect(await readReservationById(db, second.id)).toBeNull();
        expect(await readReservationDetailById(db, second.id)).toBeNull();
        expect((await readReservationDetailById(db, first.id))?.listingImageKey).toBe(
            "listings/img.jpg",
        );
    });
});

describe("cancelReservation", () => {
    it("cancels a donation claim: restores stock, refunds quota, invalidates pin", async () => {
        const db = createDb(env.DB);
        const recipientId = await seedUser(db, "verifiedRecipient");
        const { listingId } = await seedPartnerWithListing(db, {
            channel: "donation",
            discountedPrice: null,
        });
        const created = await createDonationReservation(
            db,
            {
                listingId,
                consumerId: recipientId,
                qty: 2,
                pinHash: await hashPin(PIN_SECRET, "123456"),
                now: NOW,
            },
            audit(recipientId, "reservation.create"),
        );
        if (!created) {
            throw new Error("seed failed");
        }

        const cancelled = await cancelReservation(
            db,
            created.id,
            created.consumerId,
            NOW,
            audit(created.consumerId, "reservation.cancel"),
        );
        expect(cancelled?.status).toBe("cancelled");
        expect(await readListingQty(db, listingId)).toBe(5);
        const quotaAfter = await readDonationQuotaForDay(db, recipientId, utcDay(NOW));
        expect(quotaAfter?.used).toBe(0);
        const pinRow = await readPinByReservationId(db, created.id);
        expect(pinRow).toBeNull();
        expect(
            await cancelReservation(
                db,
                created.id,
                created.consumerId,
                NOW,
                audit(created.consumerId, "reservation.cancel"),
            ),
        ).toBeNull();
        expect(await auditActions(db, created.id)).toEqual([
            "reservation.cancel",
            "reservation.create",
        ]);
    });

    it("cancels a pending discount claim and restores stock", async () => {
        const db = createDb(env.DB);
        const consumerId = await seedUser(db);
        const { listingId } = await seedPartnerWithListing(db);
        const created = await createDiscountReservation(
            db,
            {
                listingId,
                consumerId,
                qty: 3,
                now: NOW,
            },
            audit(consumerId, "reservation.create"),
        );
        if (!created) {
            throw new Error("seed failed");
        }
        const cancelled = await cancelReservation(
            db,
            created.id,
            created.consumerId,
            NOW,
            audit(created.consumerId, "reservation.cancel"),
        );
        expect(cancelled?.status).toBe("cancelled");
        expect(cancelled?.cancelledById).toBe(created.consumerId);
        expect(await readListingQty(db, listingId)).toBe(5);
    });
});

describe("expireStaleReservations", () => {
    it("flips stale pending reservations once, restoring stock and quota", async () => {
        const db = createDb(env.DB);
        const recipientId = await seedUser(db, "verifiedRecipient");
        const { listingId, locationId, partnerId } = await seedPartnerWithListing(db, {
            channel: "donation",
            discountedPrice: null,
        });
        const { donationquota } = await import("@/db/schemas/donationquota");
        const reservationId = crypto.randomUUID();
        const quotaId = crypto.randomUUID();
        await runBatch(db, [
            db.update(listing).set({ remainingQty: 3 }).where(eq(listing.id, listingId)),
            db.insert(donationquota).values({
                id: quotaId,
                userId: recipientId,
                day: utcDay(NOW),
                used: 1,
                createdAt: NOW,
                updatedAt: NOW,
            }),
            db.insert(reservation).values({
                id: reservationId,
                orderCode: "DN-0042",
                listingId,
                partnerId,
                consumerId: recipientId,
                qty: 2,
                totalPrice: 0,
                pickupBy: new Date("2026-06-02T10:00:00Z"),
                locationId,
                status: "pending",
                createdAt: NOW,
                updatedAt: NOW,
            }),
        ]);

        const after = new Date("2026-06-02T11:00:00Z");
        expect(await expireStaleReservations(db, after)).toContain(reservationId);
        expect(await expireStaleReservations(db, after)).not.toContain(reservationId);
        expect((await readReservationById(db, reservationId))?.status).toBe("expired");
        expect(await readListingQty(db, listingId)).toBe(5);
        expect((await readDonationQuotaForDay(db, recipientId, utcDay(NOW)))?.used).toBe(0);
    });

    it("expires a stale confirmed claim, invalidating its pin, scoped by filter", async () => {
        const db = createDb(env.DB);
        const recipientId = await seedUser(db, "verifiedRecipient");
        const { listingId } = await seedPartnerWithListing(db, {
            channel: "donation",
            discountedPrice: null,
        });
        const created = await createDonationReservation(
            db,
            {
                listingId,
                consumerId: recipientId,
                qty: 2,
                pickupBy: new Date("2026-06-02T10:00:00Z"),
                pinHash: await hashPin(PIN_SECRET, "123456"),
                now: NOW,
            },
            audit(recipientId, "reservation.create"),
        );
        if (!created) {
            throw new Error("seed failed");
        }
        const after = new Date("2026-06-02T11:00:00Z");
        expect(await expireStaleReservations(db, after, { id: "other" })).toEqual([]);
        expect(await expireStaleReservations(db, after, { consumerId: recipientId })).toEqual([
            created.id,
        ]);
        expect((await readReservationById(db, created.id))?.status).toBe("expired");
        expect(await readListingQty(db, listingId)).toBe(5);
        expect((await readDonationQuotaForDay(db, recipientId, utcDay(NOW)))?.used).toBe(0);
        expect(await readPinByReservationId(db, created.id)).toBeNull();
    });
});

describe("pin validation state", () => {
    it("increments failed attempts and locks at the cap", async () => {
        const db = createDb(env.DB);
        const recipientId = await seedUser(db, "verifiedRecipient");
        const { listingId } = await seedPartnerWithListing(db, {
            channel: "donation",
            discountedPrice: null,
        });
        const created = await createDonationReservation(
            db,
            {
                listingId,
                consumerId: recipientId,
                qty: 1,
                pinHash: await hashPin(PIN_SECRET, "123456"),
                now: NOW,
            },
            audit(recipientId, "reservation.create"),
        );
        if (!created) {
            throw new Error("seed failed");
        }
        const reservationId = created.id;

        for (let attempt = 1; attempt <= 4; attempt += 1) {
            const result = await recordFailedPinAttempt(
                db,
                reservationId,
                NOW,
                audit(created.partnerId, "reservation.validate"),
            );
            expect(result).toMatchObject({ attempts: attempt, locked: false });
        }
        const fifth = await recordFailedPinAttempt(
            db,
            reservationId,
            NOW,
            audit(created.partnerId, "reservation.validate"),
        );
        expect(fifth).toMatchObject({ attempts: 5, locked: true });

        expect(
            await recordFailedPinAttempt(
                db,
                reservationId,
                NOW,
                audit(created.partnerId, "reservation.validate"),
            ),
        ).toBeNull();
        const pinState = await readReservationPinState(db, reservationId);
        expect(pinState?.pinLocked).toBe(true);
        expect(pinState?.pinAttempts).toBe(5);
        expect(await auditActions(db, reservationId)).toHaveLength(6);
    });

    it("unlocks a locked pin as admin", async () => {
        const db = createDb(env.DB);
        const recipientId = await seedUser(db, "verifiedRecipient");
        const { listingId } = await seedPartnerWithListing(db, {
            channel: "donation",
            discountedPrice: null,
        });
        const created = await createDonationReservation(
            db,
            {
                listingId,
                consumerId: recipientId,
                qty: 1,
                pinHash: await hashPin(PIN_SECRET, "123456"),
                now: NOW,
            },
            audit(recipientId, "reservation.create"),
        );
        if (!created) {
            throw new Error("seed failed");
        }
        const reservationId = created.id;
        for (let attempt = 0; attempt < 5; attempt += 1) {
            await recordFailedPinAttempt(
                db,
                reservationId,
                NOW,
                audit(created.partnerId, "reservation.validate"),
            );
        }
        const unlocked = await unlockReservationPin(
            db,
            reservationId,
            NOW,
            audit(created.partnerId, "reservation.unlock"),
        );
        expect(unlocked?.pinAttempts).toBe(0);
        const pinState = await readReservationPinState(db, reservationId);
        expect(pinState?.pinLocked).toBe(false);
    });

    it("completes a confirmed reservation with a receipt and clears the pin", async () => {
        const db = createDb(env.DB);
        const recipientId = await seedUser(db, "verifiedRecipient");
        const { listingId } = await seedPartnerWithListing(db, {
            channel: "donation",
            discountedPrice: null,
        });
        const created = await createDonationReservation(
            db,
            {
                listingId,
                consumerId: recipientId,
                qty: 1,
                pinHash: await hashPin(PIN_SECRET, "123456"),
                now: NOW,
            },
            audit(recipientId, "reservation.create"),
        );
        if (!created) {
            throw new Error("seed failed");
        }
        const completed = await completeValidatedReservation(
            db,
            created.id,
            NOW,
            audit(created.partnerId, "reservation.validate"),
        );
        expect(completed?.reservation.status).toBe("completed");
        expect(completed?.receiptId).toBeTruthy();
        expect(await readPinByReservationId(db, created.id)).toBeNull();
        expect(
            await completeValidatedReservation(
                db,
                created.id,
                NOW,
                audit(created.partnerId, "reservation.validate"),
            ),
        ).toBeNull();
    });
});
